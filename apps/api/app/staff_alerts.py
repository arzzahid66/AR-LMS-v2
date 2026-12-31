"""A staff member's own phone alerts (Web Push subscribe / unsubscribe / status).

Why this lives in core, not in a module: `push_subscriptions` is one generic
table per login (app.core.push), but its only subscribe surface used to be the
parent attendance-alerts flow (`/api/v1/parent/alerts/phone`, module
`attendance` + flag `attendance_alerts` + parent role). Live-class reminders
queue the host teacher too, so a teacher who is not also a parent at the
school had no way to subscribe and every teacher row ended `no_phone` — the
same at a school piloting live classes without attendance alerts.

This is the staff counterpart, mirroring the parent shapes (minus the
attendance mute, which is a parent-only setting): own device only, the login
comes from the token (never the body), and every query runs in the caller's
tenant transaction, so RLS scopes it to this school and `only_user` /
own-id filters scope it to this login. No new table, permission or flag.

Gating: subscribing needs a push-producing feature on for the school — any
whole (module, flag) pair in `push.PUSH_FEATURES` (attendance alerts, live
classes, chat, school website, announcements, leave requests), the same shared
gate as the parent surface (app.parent_alerts), checked as pairs so a flag left on while its module
is off does not open the surface. Status and unsubscribe stay reachable for
any staff login even with every feature off, so turning a feature off never
strands a phone a teacher cannot remove; the senders recheck eligibility at
send time either way. An inactive staff record may read status and
unsubscribe, but not subscribe. Status `enabled` means "this login may turn
alerts on now" (a pair is on AND the login may subscribe), so the UI
never offers a Turn on the API would refuse; with `enabled` false but
`phones` above zero it shows the turn-off card instead.

Who may use this surface: a login linked to a staff record (the teacher
case), or an office login holding school-wide `website.view` with no staff
record — an admin/principal login often has none, and admission-inquiry
pushes ring exactly those logins, so requiring a staff record would mute
the office the feature exists for. The same holds for a leave decider
holding `attendance.manage` and `academics.manage` at one branch (the
office half of leave.py's decide rule; class teachers are staff-linked
already): leave-request pushes ring exactly those logins, staff record
or not, so they may subscribe too — even with an inactive staff record,
which the leave sender does not drop (the inquiry sender still does). A login
that already has a phone registered may always read status and unsubscribe
(own device only), so losing the permission or the staff link never strands a phone. Everyone
else (parent/student/accountant/branch-scoped logins without a staff
record) still gets 403; announcement recipients are all staff-linked,
so the announcements pair needs no extra clause here.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from app.core import push
from app.core.csvfile import NO_STORE
from app.core.rbac import DENIED, load_access, load_own_staff
from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED, ApiError
from app.core.tenancy import CurrentTenantDB


async def _no_store(response: Response) -> None:
    response.headers.update(NO_STORE)


router = APIRouter(
    prefix="/api/v1/staff/alerts",
    tags=["staff alerts"],
    dependencies=[Depends(_no_store)],
    responses={
        **TENANT_ERRORS,
        **UNAUTHORIZED,
        403: {"model": ApiError, "description": "Not a staff login, or phone alerts are off"},
        409: {"model": ApiError, "description": "Alerts are not set up on the server"},
    },
)


class Caller:
    """This login's standing on the staff alerts surface."""

    def __init__(self, *, may_subscribe: bool) -> None:
        self.may_subscribe = may_subscribe


async def require_staff_or_office(request: Request, db: CurrentTenantDB) -> Caller:
    """403 unless this login is staff-linked, holds school-wide
    `website.view` (the office inbox authZ, office.py), may decide leave
    requests as office (attendance + academics manage at one branch,
    leave.py), or already has a phone registered here
    (status/unsubscribe only, never stranded)."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=403, detail=DENIED)
    own = await load_own_staff(db.session, db.user_id)
    access = await load_access(db.session, db.user_id)
    office = access.has_global("website.view")
    # Leave decider (office half): both permissions at one branch, an
    # all-branches grant covering every branch. The sender rechecks
    # the exact section scope; this only opens the own-device surface.
    branches = {g.branch_id for g in access.grants}
    leave_office = any(
        {"attendance.manage", "academics.manage"} <= access.permissions_at(branch)
        for branch in branches
    )
    if own is None and not office and not leave_office:
        phones = await push.count_phones(db.session, db.user_id, request.state.token_version)
        if phones == 0:
            raise HTTPException(status_code=403, detail=DENIED)
        return Caller(may_subscribe=False)
    # An inactive staff record never subscribes for the inquiry
    # sender, which drops it too — but a leave decider's ring does
    # not depend on the staff record, so that clause still may.
    may = leave_office or (own.active if own is not None else office)
    return Caller(may_subscribe=may)


require_staff_or_office.staff_only = True  # type: ignore[attr-defined]  # route-coverage test

Mine = Annotated[Caller, Depends(require_staff_or_office)]


class StaffAlertSettings(BaseModel):
    enabled: bool  # this login may subscribe now: a (module, flag) pair is on and it may subscribe
    sending_configured: bool
    public_key: str | None  # the browser's applicationServerKey (base64url)
    phones: int  # this login's phones that are turned on


class StaffPhoneIn(BaseModel):
    # no constraints here: a validation error would echo the values back
    endpoint: str = ""
    p256dh: str = ""
    auth: str = ""


class StaffPhoneOff(BaseModel):
    endpoint: str = ""


class StaffPhones(BaseModel):
    phones: int


def _me(db: CurrentTenantDB) -> UUID:
    if db.user_id is None:  # unreachable: the caller guard already authenticated
        raise HTTPException(status_code=403, detail=DENIED)
    return db.user_id


@router.get("", operation_id="getMyStaffAlertSettings")
async def get_my_staff_alert_settings(
    request: Request, db: CurrentTenantDB, own: Mine
) -> StaffAlertSettings:
    key = push.public_key()
    return StaffAlertSettings(
        enabled=own.may_subscribe and (await push.push_gate(db.session)).any_on,
        sending_configured=key is not None,
        public_key=key,
        phones=await push.count_phones(db.session, _me(db), request.state.token_version),
    )


@router.put(
    "/phone",
    operation_id="turnOnMyStaffAlerts",
    responses={422: {"model": ApiError, "description": "Not a supported push subscription"}},
)
async def turn_on_my_staff_alerts(
    body: StaffPhoneIn, request: Request, db: CurrentTenantDB, own: Mine
) -> StaffPhones:
    """Safe to repeat (call it on app start while the browser has a subscription). The phone
    leaves whatever other login in this school had it, as on the parent flow."""
    if not own.may_subscribe or not (await push.push_gate(db.session)).any_on:
        raise HTTPException(status_code=403, detail="phone alerts are not enabled")
    if push.public_key() is None:
        raise HTTPException(status_code=409, detail="alerts are not set up yet")
    if not push.allowed_endpoint(body.endpoint) or not push.valid_keys(body.p256dh, body.auth):
        raise HTTPException(status_code=422, detail="this browser's push service is not supported")
    n = await push.add_phone(
        db.session,
        _me(db),
        request.state.token_version,
        body.endpoint,
        body.p256dh,
        body.auth,
    )
    return StaffPhones(phones=n)


@router.post("/phone/off", operation_id="turnOffMyStaffAlerts", status_code=204)
async def turn_off_my_staff_alerts(body: StaffPhoneOff, db: CurrentTenantDB, own: Mine) -> Response:
    """Own device only, and reachable even when the feature is off, so a phone
    can always be removed. Another login's phone is untouched."""
    await push.drop_phone(db.session, body.endpoint, only_user=_me(db))
    return Response(status_code=204)
