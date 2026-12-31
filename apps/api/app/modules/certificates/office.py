"""Certificate office: templates, issuing with serials, list, revoke.

Templates are school-wide wording, so writing them needs
`certificates.manage` through an all-branches assignment; a branch-scoped
manager may still issue/revoke for students of their own branches.
Issued certificates are snapshots: never edited, only revoked with a
reason. Out-of-scope items answer 404, like missing ones.
"""

from datetime import date
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.certificates.common import (
    CERT_COUNT,
    CERT_SELECT,
    ERRORS,
    MANAGE,
    VIEW,
    IssuedCertificateOut,
    IssuedCertificatePage,
    CertificateIssueIn,
    Kind,
    Page,
    PageSize,
    CertificateRevokeIn,
    CertificateStudentPick,
    CertificateTemplateIn,
    CertificateTemplateOut,
    certificate_by_id,
    certificate_date,
    certificate_out,
    render_body,
    scope_ids,
    unknown_placeholders,
)

router = APIRouter(tags=["certificates"], responses=ERRORS)

_TEMPLATE_SELECT = (
    "SELECT id, name, kind, title, body, orientation, is_active FROM certificate_templates"
)


def _check_template(body: CertificateTemplateIn) -> None:
    unknown = unknown_placeholders(body.body)
    if unknown:
        raise HTTPException(
            status_code=422,
            detail=f"unknown placeholder: {{{unknown[0]}}}",
        )


async def _template(db: CurrentTenantDB, template_id: UUID) -> CertificateTemplateOut:
    row = (
        await db.session.execute(text(_TEMPLATE_SELECT + " WHERE id = :id"), {"id": template_id})
    ).first()
    if row is None:
        raise not_found("template")
    return CertificateTemplateOut(**row._asdict())


@router.get("/templates", operation_id="certificatesListTemplates")
async def list_templates(
    db: CurrentTenantDB,
    _: Annotated[Access, guard(VIEW)],
    include_inactive: bool = False,
) -> list[CertificateTemplateOut]:
    rows = (
        await db.session.execute(
            text(_TEMPLATE_SELECT + " WHERE (:all OR is_active) ORDER BY kind, lower(name)"),
            {"all": include_inactive},
        )
    ).all()
    return [CertificateTemplateOut(**r._asdict()) for r in rows]


@router.post("/templates", operation_id="certificatesCreateTemplate", status_code=201)
async def create_template(
    body: CertificateTemplateIn,
    db: CurrentTenantDB,
    _: Annotated[Access, guard(MANAGE, school_wide=True)],
) -> CertificateTemplateOut:
    _check_template(body)
    template_id = uuid4()
    try:
        await db.session.execute(
            text(
                "INSERT INTO certificate_templates (id, name, kind, title, body, orientation)"
                " VALUES (:id, :name, :kind, :title, :body, :orientation)"
            ),
            {"id": template_id, **body.model_dump()},
        )
    except IntegrityError:
        raise HTTPException(
            status_code=409, detail="a template with this name already exists"
        ) from None
    return await _template(db, template_id)


@router.patch("/templates/{template_id}", operation_id="certificatesUpdateTemplate")
async def update_template(
    template_id: UUID,
    body: CertificateTemplateIn,
    db: CurrentTenantDB,
    _: Annotated[Access, guard(MANAGE, school_wide=True)],
) -> CertificateTemplateOut:
    _check_template(body)
    await _template(db, template_id)
    try:
        await db.session.execute(
            text(
                "UPDATE certificate_templates SET name = :name, kind = :kind, title = :title,"
                " body = :body, orientation = :orientation WHERE id = :id"
            ),
            {"id": template_id, **body.model_dump()},
        )
    except IntegrityError:
        raise HTTPException(
            status_code=409, detail="a template with this name already exists"
        ) from None
    return await _template(db, template_id)


@router.post("/templates/{template_id}/active", operation_id="certificatesSetTemplateActive")
async def set_template_active(
    template_id: UUID,
    db: CurrentTenantDB,
    _: Annotated[Access, guard(MANAGE, school_wide=True)],
    active: bool = True,
) -> CertificateTemplateOut:
    await _template(db, template_id)
    await db.session.execute(
        text("UPDATE certificate_templates SET is_active = :a WHERE id = :id"),
        {"id": template_id, "a": active},
    )
    return await _template(db, template_id)


@router.get("/students", operation_id="certificatesPickStudents")
async def pick_students(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    search: Annotated[str, Query(min_length=1, max_length=100)],
) -> list[CertificateStudentPick]:
    """Student picker for issuing, inside the caller's manage branches only
    (payroll pickers precedent: no students.view needed)."""
    rows = (
        await db.session.execute(
            text(
                "SELECT st.id, trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS name,"
                " st.admission_no, st.branch_id, b.name AS branch_name,"
                " CASE WHEN cls.id IS NULL THEN NULL"
                "      ELSE cls.name || ' - ' || sec.name END AS class_label,"
                " st.status"
                " FROM students st JOIN branches b ON b.id = st.branch_id"
                " LEFT JOIN enrollments e ON e.student_id = st.id AND e.status = 'enrolled'"
                "   AND e.session_id = (SELECT id FROM academic_sessions WHERE is_current)"
                " LEFT JOIN sections sec ON sec.id = e.section_id"
                " LEFT JOIN classes cls ON cls.id = sec.class_id"
                " WHERE (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
                "   AND (st.admission_no ILIKE '%' || :q || '%'"
                "        OR trim(st.first_name || ' ' || coalesce(st.last_name, ''))"
                "           ILIKE '%' || :q || '%')"
                " ORDER BY name, st.admission_no LIMIT 20"
            ),
            {"scope": scope_ids(access, MANAGE), "q": search},
        )
    ).all()
    return [CertificateStudentPick(**r._asdict()) for r in rows]


async def _next_serial(db: CurrentTenantDB, issued_on: date) -> str:
    """CERT-YYYY-NNNNNN, sequential per school and year. The advisory lock
    (held to commit) serializes issuers of this school; the unique index
    is the backstop."""
    await db.session.execute(
        text("SELECT pg_advisory_xact_lock(hashtext('certificates'), hashtext(:t))"),
        {"t": str(db.tenant_id)},
    )
    prefix = f"CERT-{issued_on.year}-"
    last = (
        await db.session.execute(
            text(
                "SELECT max(substring(serial_no FROM CAST(:n AS int))::int)"
                " FROM issued_certificates"
                " WHERE serial_no LIKE :prefix"
            ),
            {"n": len(prefix) + 1, "prefix": prefix + "%"},
        )
    ).scalar_one()
    return f"{prefix}{(last or 0) + 1:06d}"


@router.post("/issue", operation_id="certificatesIssue", status_code=201)
async def issue_certificate(
    body: CertificateIssueIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> IssuedCertificateOut:
    template = await _template(db, body.template_id)
    if not template.is_active:
        raise HTTPException(status_code=422, detail="this template is switched off")
    student = (
        await db.session.execute(
            text(
                "SELECT st.id, st.branch_id, st.admission_no, st.status,"
                " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS name,"
                " CASE WHEN cls.id IS NULL THEN NULL"
                "      ELSE cls.name || ' - ' || sec.name END AS class_label,"
                " (SELECT name FROM tenants WHERE id = :tenant) AS school_name,"
                " (SELECT coalesce(b.default_locale, 'en') FROM tenant_branding b"
                "   WHERE b.tenant_id = :tenant) AS default_locale,"
                " (now() AT TIME ZONE (SELECT timezone FROM tenants WHERE id = :tenant))::date"
                "   AS today"
                " FROM students st"
                " LEFT JOIN enrollments e ON e.student_id = st.id AND e.status = 'enrolled'"
                "   AND e.session_id = (SELECT id FROM academic_sessions WHERE is_current)"
                " LEFT JOIN sections sec ON sec.id = e.section_id"
                " LEFT JOIN classes cls ON cls.id = sec.class_id"
                " WHERE st.id = :id"
            ),
            {"id": body.student_id, "tenant": db.tenant_id},
        )
    ).first()
    if student is None or not branch_in_scope(access, MANAGE, student.branch_id):
        raise not_found("student")
    if student.status == "inactive":
        raise HTTPException(
            status_code=422, detail="this student is inactive; no certificate can be issued"
        )
    issued_on = body.issued_on or student.today
    if issued_on > student.today:
        raise HTTPException(status_code=422, detail="the issue date cannot be in the future")
    serial = await _next_serial(db, issued_on)
    rendered = render_body(
        template.body,
        {
            "student_name": student.name,
            "admission_no": student.admission_no,
            "class": student.class_label or "",
            "school_name": student.school_name,
            "date": certificate_date(issued_on, student.default_locale),
            "serial": serial,
            "reason": body.reason.strip(),
        },
    )
    certificate_id = uuid4()
    await db.session.execute(
        text(
            "INSERT INTO issued_certificates (id, template_id, student_id, branch_id, serial_no,"
            " kind, title, body, student_name, admission_no, class_label, orientation, issued_on)"
            " VALUES (:id, :template, :student, :branch, :serial, :kind, :title, :body,"
            " :name, :admission, :class_label, :orientation, :issued_on)"
        ),
        {
            "id": certificate_id,
            "template": template.id,
            "student": student.id,
            "branch": student.branch_id,
            "serial": serial,
            "kind": template.kind,
            "title": template.title,
            "body": rendered,
            "name": student.name,
            "admission": student.admission_no,
            "class_label": student.class_label,
            "orientation": template.orientation,
            "issued_on": issued_on,
        },
    )
    issued = await certificate_by_id(db.session, certificate_id)
    if issued is None:  # just inserted in this transaction
        raise RuntimeError("issued certificate vanished")
    return issued


def _list_sql(where: str) -> tuple[str, str]:
    """(list, count) SQL for one constant WHERE clause; values stay bound."""
    return (
        CERT_SELECT + where + " ORDER BY c.issued_on DESC, c.serial_no DESC LIMIT :lim OFFSET :off",
        CERT_COUNT + where,
    )


@router.get("/issued", operation_id="certificatesListIssued")
async def list_issued(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    kind: Kind | None = None,
    status: Literal["issued", "revoked"] | None = None,
    branch_id: UUID | None = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
    page: Page = 1,
    page_size: PageSize = 50,
) -> IssuedCertificatePage:
    where = (
        " WHERE (CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
        " AND (CAST(:kind AS text) IS NULL OR c.kind = :kind)"
        " AND (CAST(:st AS text) IS NULL OR c.status = :st)"
        " AND (CAST(:bid AS uuid) IS NULL OR c.branch_id = :bid)"
        " AND (CAST(:q AS text) IS NULL OR c.serial_no ILIKE '%' || :q || '%'"
        "      OR c.admission_no ILIKE '%' || :q || '%'"
        "      OR c.student_name ILIKE '%' || :q || '%')"
    )
    params: dict[str, object] = {
        "scope": scope_ids(access, VIEW),
        "kind": kind,
        "st": status,
        "bid": branch_id,
        "q": search,
    }
    list_sql, count_sql = _list_sql(where)
    total = (await db.session.execute(text(count_sql), params)).scalar_one()
    rows = (
        await db.session.execute(
            text(list_sql), {**params, "lim": page_size, "off": (page - 1) * page_size}
        )
    ).all()
    return IssuedCertificatePage(
        items=[certificate_out(r) for r in rows], total=total, page=page, page_size=page_size
    )


@router.get("/issued/{certificate_id}", operation_id="certificatesGetIssued")
async def get_issued(
    certificate_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
) -> IssuedCertificateOut:
    cert = await certificate_by_id(db.session, certificate_id)
    if cert is None or not branch_in_scope(access, VIEW, cert.branch_id):
        raise not_found("certificate")
    return cert


@router.post("/issued/{certificate_id}/revoke", operation_id="certificatesRevoke")
async def revoke_certificate(
    certificate_id: UUID,
    body: CertificateRevokeIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> IssuedCertificateOut:
    cert = await certificate_by_id(db.session, certificate_id)
    if cert is None or not branch_in_scope(access, MANAGE, cert.branch_id):
        raise not_found("certificate")
    if cert.status == "revoked":  # idempotent: the first reason stands
        return cert
    await db.session.execute(
        text(
            "UPDATE issued_certificates SET status = 'revoked', revoked_at = now(),"
            " revoke_reason = :reason WHERE id = :id AND status = 'issued'"
        ),
        {"id": certificate_id, "reason": body.reason.strip()},
    )
    revoked = await certificate_by_id(db.session, certificate_id)
    if revoked is None:  # row existed above, in this transaction
        raise RuntimeError("revoked certificate vanished")
    return revoked
