"""Seed realistic demo data into ONE existing school (principal demo).

API-driven and idempotent: safe to re-run. It never creates a school and never
changes the school name/branding. Core data (classes, sections, subjects,
teachers, students, teacher assignments) must succeed; feature flows whose
module/flag is off for the school (fees, attendance, diary, timetable, exams,
announcements, parent login) print SKIP and the script continues, so the
coordinator can switch the module/flag on for the demo school and re-run.

Usage (coordinator, against the live test school):
    DEMO_API_URL=https://<api-host> \
    DEMO_TENANT_SLUG=test-school \
    DEMO_BASE_DOMAIN=<SCHOOL_BASE_DOMAIN> \
    DEMO_INTERNAL_SECRET=<INTERNAL_TENANT_SECRET> \
    DEMO_USERNAME=admin DEMO_PASSWORD=<admin password> \
    python scripts/seed_demo_school.py [--dry-run]

Local dev: DEMO_API_URL=http://127.0.0.1:8017 DEMO_TENANT_SLUG=al-noor
DEMO_USERNAME=admin DEMO_PASSWORD=... (X-Tenant header, dev mode only).
Secrets are read from the environment and never printed. The one exception:
a newly created parent login's one-time temporary password is printed once,
for handover to the owner (it must be changed on first login).
"""

from __future__ import annotations

import argparse
import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

CLASSES = [("Grade 5", 5), ("Grade 6", 6)]
SECTIONS = {"Grade 5": ["A"], "Grade 6": ["A"]}
SUBJECTS = ["English", "Urdu", "Mathematics", "Science", "Islamiyat", "Computer"]
TEACHERS = [
    {
        "name": "Ayesha Khan",
        "designation": "Class Teacher",
        "phone": "0300 5550101",
        "email": "ayesha.khan@demo.school",
        "employee_no": "DEMO-T01",
        "joined_on": "2023-08-01",
        "class_teacher_of": "Grade 5",
        "subjects": ["English", "Urdu"],
    },
    {
        "name": "Bilal Ahmed",
        "designation": "Subject Teacher",
        "phone": "0301 5550102",
        "email": "bilal.ahmed@demo.school",
        "employee_no": "DEMO-T02",
        "joined_on": "2022-04-11",
        "class_teacher_of": "Grade 6",
        "subjects": ["Mathematics", "Science"],
    },
    {
        "name": "Fatima Noor",
        "designation": "Subject Teacher",
        "phone": "0321 5550103",
        "email": "fatima.noor@demo.school",
        "employee_no": "DEMO-T03",
        "joined_on": "2024-01-08",
        "class_teacher_of": None,
        "subjects": ["Islamiyat", "Computer"],
    },
]
STUDENTS = [
    # first, last, gender, dob, class, guardian, relation, phone, address, blood
    (
        "Ali",
        "Hassan",
        "male",
        "2015-03-14",
        "Grade 5",
        "Hassan Raza",
        "father",
        "0300 5550201",
        "House 12, Street 4, Peoples Colony, Faisalabad",
        "B+",
    ),
    (
        "Zainab",
        "Fatima",
        "female",
        "2015-07-02",
        "Grade 5",
        "Muhammad Imran",
        "father",
        "0301 5550202",
        "House 8, Susan Road, Faisalabad",
        "O+",
    ),
    (
        "Usman",
        "Tariq",
        "male",
        "2014-11-21",
        "Grade 5",
        "Tariq Mehmood",
        "father",
        "0322 5550203",
        "House 3, D Ground, Faisalabad",
        "A+",
    ),
    (
        "Maryam",
        "Siddiqui",
        "female",
        "2014-01-30",
        "Grade 6",
        "Shazia Siddiqui",
        "mother",
        "0333 5550204",
        "House 21, Madina Town, Faisalabad",
        "AB+",
    ),
    (
        "Hamza",
        "Shahzad",
        "male",
        "2013-09-09",
        "Grade 6",
        "Shahzad Iqbal",
        "father",
        "0345 5550205",
        "House 5, Jaranwala Road, Faisalabad",
        "B-",
    ),
    (
        "Iqra",
        "Batool",
        "female",
        "2014-05-17",
        "Grade 6",
        "Nasreen Batool",
        "mother",
        "0302 5550206",
        "House 17, Canal Road, Faisalabad",
        "O-",
    ),
]
TUITION_PKR = {"Grade 5": 3500, "Grade 6": 4000}


class Api:
    def __init__(self, base: str, headers: dict[str, str], dry_run: bool) -> None:
        self.base = base.rstrip("/")
        self.headers = headers
        self.dry_run = dry_run
        self.token = ""

    def call(self, method: str, path: str, body: dict | None = None) -> tuple[int, object]:
        if self.dry_run and method != "GET" and path != "/auth/login":
            print(f"  [dry-run] {method} {path}")
            return 200, {}
        req = urllib.request.Request(  # noqa: S310 - scheme checked in main()
            f"{self.base}/api/v1{path}",
            method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={
                "Content-Type": "application/json",
                **self.headers,
                **({"Authorization": f"Bearer {self.token}"} if self.token else {}),
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as res:  # noqa: S310
                raw = res.read()
                return res.status, (json.loads(raw) if raw else None)
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                return e.code, json.loads(raw)
            except ValueError:
                return e.code, {"detail": raw.decode(errors="replace")[:300]}

    def must(self, method: str, path: str, body: dict | None = None) -> object:
        status, data = self.call(method, path, body)
        if status >= 300:
            raise SystemExit(f"FAILED {method} {path} -> {status}: {data}")
        return data


def items(data: object) -> list[dict]:
    if isinstance(data, dict) and isinstance(data.get("items"), list):
        return data["items"]
    return data if isinstance(data, list) else []


def find(rows: list[dict], **match: object) -> dict | None:
    return next((r for r in rows if all(r.get(k) == v for k, v in match.items())), None)


def optional(name: str, fn) -> None:
    """Feature flow: module/flag off (403/404) is a SKIP, anything else fails."""
    try:
        fn()
    except Skip as e:
        print(f"SKIP {name}: {e}")


class Skip(Exception):
    pass


def check(status: int, data: object, what: str) -> object:
    if status in (403, 404):
        raise Skip(f"{what} not available for this school ({status}: {data})")
    if status >= 300:
        raise SystemExit(f"FAILED {what} -> {status}: {data}")
    return data


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dry-run", action="store_true", help="print writes, change nothing")
    args = ap.parse_args()

    base = os.environ.get("DEMO_API_URL", "http://127.0.0.1:8000")
    if not base.startswith(("http://", "https://")):
        raise SystemExit("DEMO_API_URL must start with http:// or https://")
    slug = os.environ.get("DEMO_TENANT_SLUG", "")
    username = os.environ.get("DEMO_USERNAME", "admin")
    password = os.environ.get("DEMO_PASSWORD", "")
    if not slug or not password:
        raise SystemExit("Set DEMO_TENANT_SLUG and DEMO_PASSWORD (see module docstring).")
    secret = os.environ.get("DEMO_INTERNAL_SECRET", "")
    base_domain = os.environ.get("DEMO_BASE_DOMAIN", "")
    if secret and base_domain:  # live: same headers the web server sends
        headers = {
            "X-Internal-Tenant-Host": f"{slug}.{base_domain}",
            "X-Internal-Tenant-Secret": secret,
        }
    else:  # local dev only
        headers = {"X-Tenant": slug}
    api = Api(base, headers, args.dry_run)

    login = api.must("POST", "/auth/login", {"username": username, "password": password})
    api.token = login["access_token"]  # type: ignore[index]
    tenant = api.must("GET", "/tenant")
    print(f"School: {tenant.get('name')} (slug {slug}) — name left unchanged")  # type: ignore[attr-defined]
    branches = items(api.must("GET", "/branches"))
    branch = next((b for b in branches if b.get("is_main")), branches[0])
    sessions = items(api.must("GET", "/academic-sessions"))
    session = next((s for s in sessions if s.get("is_current")), None)
    if session is None:
        today = datetime.now(ZoneInfo("Asia/Karachi")).date()
        session = api.must(
            "POST",
            "/academic-sessions",
            {
                "name": f"{today.year}-{today.year + 1}",
                "starts_on": f"{today.year}-04-01",
                "ends_on": f"{today.year + 1}-03-31",
                "is_current": True,
            },
        )
        print(f"Created current session {session['name']}")  # type: ignore[index]

    # ---- classes, sections, subjects -------------------------------------
    classes = {c["name"]: c for c in items(api.must("GET", "/students/classes"))}
    for name, order in CLASSES:
        if name not in classes:
            classes[name] = api.must(  # type: ignore[assignment]
                "POST",
                "/students/classes",
                {"name": name, "level_order": order, "branch_id": branch["id"]},
            )
            print(f"Added class {name}")
    sections: dict[str, dict] = {}
    for class_name, names in SECTIONS.items():
        existing = {s["name"]: s for s in classes[class_name].get("sections", [])}
        for sec_name in names:
            if sec_name not in existing:
                existing[sec_name] = api.must(  # type: ignore[assignment]
                    "POST",
                    "/students/sections",
                    {"name": sec_name, "class_id": classes[class_name]["id"], "capacity": 40},
                )
                print(f"Added section {class_name} - {sec_name}")
            sections[class_name] = existing[sec_name]
    subjects = {s["name"]: s for s in items(api.must("GET", "/students/subjects"))}
    for name in SUBJECTS:
        if name not in subjects:
            subjects[name] = api.must("POST", "/students/subjects", {"name": name})  # type: ignore[assignment]
            print(f"Added subject {name}")
    subject_ids = [subjects[n]["id"] for n in SUBJECTS]
    for class_name, _ in CLASSES:
        api.must(
            "PUT",
            f"/students/classes/{classes[class_name]['id']}/subjects",
            {
                "subject_ids": subject_ids,
                "expected_subject_ids": classes[class_name].get("subject_ids", []),
            },
        )
    print("Subjects picked for Grade 5 and Grade 6:", ", ".join(SUBJECTS))

    # ---- teachers + assignments ------------------------------------------
    staff_rows = items(api.must("GET", "/students/staff?status=active&page_size=200"))
    teachers: dict[str, dict] = {}
    for t in TEACHERS:
        row = find(staff_rows, employee_no=t["employee_no"]) or find(staff_rows, name=t["name"])
        if row is None:
            row = api.must(  # type: ignore[assignment]
                "POST",
                "/students/staff",
                {
                    "name": t["name"],
                    "designation": t["designation"],
                    "phone": t["phone"],
                    "email": t["email"],
                    "employee_no": t["employee_no"],
                    "joined_on": t["joined_on"],
                    "branch_id": branch["id"],
                    "shift_start": "08:00",
                    "shift_end": "14:00",
                },
            )
            print(f"Added teacher {t['name']} ({t['designation']})")
        teachers[t["name"]] = row
    for t in TEACHERS:
        if t["class_teacher_of"]:
            sec = sections[t["class_teacher_of"]]
            api.must(
                "PUT",
                f"/students/sections/{sec['id']}/class-teacher",
                {"staff_id": teachers[t["name"]]["id"]},
            )
            print(f"Class teacher: {t['class_teacher_of']} - A = {t['name']}")
        for class_name, _ in CLASSES:
            for subject in t["subjects"]:
                status, data = api.call(
                    "POST",
                    "/students/teaching-assignments",
                    {
                        "staff_id": teachers[t["name"]]["id"],
                        "section_id": sections[class_name]["id"],
                        "subject_id": subjects[subject]["id"],
                    },
                )
                if status == 409:
                    pass  # already assigned
                elif status in (403, 404):
                    print(
                        f"SKIP subject assignment {subject} ({class_name}): "
                        "teaching_assignments flag off for this school"
                    )
                elif status >= 300:
                    raise SystemExit(f"FAILED subject assignment -> {status}: {data}")
                else:
                    print(f"Subject teacher: {subject} in {class_name} - A = {t['name']}")

    # ---- students ---------------------------------------------------------
    students: dict[str, dict] = {}
    for i, (
        first,
        last,
        gender,
        dob,
        class_name,
        guardian,
        relation,
        phone,
        address,
        blood,
    ) in enumerate(STUDENTS, start=1):
        admission = f"DEMO-{i:03d}"
        found = items(api.must("GET", f"/students?q={admission}&page_size=5"))
        row = find(found, admission_no=admission)
        if row is None:
            g_first, _, g_last = guardian.partition(" ")
            row = api.must(  # type: ignore[assignment]
                "POST",
                "/students",
                {
                    "first_name": first,
                    "last_name": last,
                    "gender": gender,
                    "dob": dob,
                    "admission_no": admission,
                    "blood_group": blood,
                    "family_address": address,
                    "section_id": sections[class_name]["id"],
                    "guardians": [
                        {
                            "first_name": g_first,
                            "last_name": g_last or None,
                            "relation": relation,
                            "phone": phone,
                            "is_primary": True,
                        }
                    ],
                },
            )
            print(f"Added student {first} {last} ({admission}) in {class_name} - A")
        students[admission] = row

    today = datetime.now(ZoneInfo("Asia/Karachi")).date()
    period = today.strftime("%Y-%m")

    # ---- fees: heads, structure, challans, one payment --------------------
    def fees() -> None:
        status, data = api.call("GET", "/fees/heads")
        heads = {h["name"].lower(): h for h in items(check(status, data, "fees"))}
        if "tuition fee" not in heads:
            heads["tuition fee"] = check(  # type: ignore[assignment]
                *api.call(
                    "POST",
                    "/fees/heads",
                    {"name": "Tuition Fee", "kind": "primary", "frequency": "monthly"},
                ),
                "fee head",
            )
        for class_name, _ in CLASSES:
            check(
                *api.call(
                    "PUT",
                    f"/fees/structures/{classes[class_name]['id']}",
                    {
                        "items": [
                            {
                                "fee_head_id": heads["tuition fee"]["id"],
                                "amount_minor": TUITION_PKR[class_name] * 100,
                            }
                        ]
                    },
                ),
                "fee structure",
            )
            check(
                *api.call(
                    "POST",
                    "/fees/challans/generate",
                    {
                        "class_id": classes[class_name]["id"],
                        "period": period,
                        "due_date": (today + timedelta(days=10)).isoformat(),
                    },
                ),
                "challan generate",
            )
        print(f"Fees: tuition set, {period} challans generated for Grade 5 + Grade 6")
        # One cash payment (idempotency key makes re-runs safe).
        status, data = api.call(
            "POST",
            "/fees/payments",
            {
                "student_id": students["DEMO-001"]["id"],
                "amount_minor": TUITION_PKR["Grade 5"] * 100,
                "method": "cash",
                "reference": "Demo payment",
                "idempotency_key": "00000000-0000-4000-8000-00000000de01",
            },
        )
        check(status, data, "fee payment")
        print("Fees: DEMO-001 tuition paid in cash (demo payment)")

    optional("fees", fees)

    # ---- attendance today ---------------------------------------------------
    def attendance() -> None:
        marks = {"Grade 5": ["P", "P", "L"], "Grade 6": ["P", "A", "P"]}
        for class_name, statuses in marks.items():
            sec = sections[class_name]
            status, data = api.call(
                "GET", f"/attendance/sections/{sec['id']}?date={today.isoformat()}"
            )
            sheet = check(status, data, "attendance sheet")
            rows = sheet.get("students", [])  # type: ignore[attr-defined]
            demo_names = [f"{x[0]} {x[1]}" for x in STUDENTS if x[4] == class_name]
            override = dict(zip(demo_names, statuses, strict=False))
            # The sheet save needs a status for every student in the section.
            records = [
                {
                    "enrollment_id": r["enrollment_id"],
                    "status": override.get(r.get("name"), r.get("status") or "P"),
                }
                for r in rows
            ]
            expected = [
                {"enrollment_id": r["enrollment_id"], "status": r.get("status")} for r in rows
            ]
            if records:
                check(
                    *api.call(
                        "PUT",
                        f"/attendance/sections/{sec['id']}",
                        {
                            "date": today.isoformat(),
                            "records": records,
                            "expected_records": expected,
                        },
                    ),
                    "attendance save",
                )
        print(f"Attendance marked for today ({today}) in Grade 5 - A and Grade 6 - A")

    optional("attendance", attendance)

    # ---- diary ---------------------------------------------------------------
    def diary() -> None:
        # The write must name the loaded entry (stale-save guard): read the
        # slot first so a re-run edits its own entry instead of refusing.
        section_id = sections["Grade 5"]["id"]
        subject_id = subjects["English"]["id"]
        status, data = api.call(
            "GET",
            f"/diary?section_id={section_id}&subject_id={subject_id}"
            f"&date_from={today.isoformat()}&date_to={today.isoformat()}",
        )
        if status in (403, 404):
            raise Skip(f"diary not available for this school ({status}: {data})")
        existing = items(data)
        expected = (
            {k: existing[0].get(k) for k in ("homework", "note", "due_date")} if existing else None
        )
        check(
            *api.call(
                "PUT",
                "/diary",
                {
                    "section_id": section_id,
                    "subject_id": subject_id,
                    "entry_date": today.isoformat(),
                    "due_date": (today + timedelta(days=1)).isoformat(),
                    "homework": "Read Lesson 4 and write five sentences about your school.",
                    "note": "Demo diary entry",
                    "expected": expected,
                },
            ),
            "diary",
        )
        print("Diary: English homework added for Grade 5 - A")

    optional("diary", diary)

    # ---- timetable (Monday periods 1-3, both sections) -----------------------
    def timetable() -> None:
        plans = {
            "Grade 5": [
                (1, "08:00", "08:40", "English", "Ayesha Khan"),
                (2, "08:40", "09:20", "Mathematics", "Bilal Ahmed"),
                (3, "09:20", "10:00", "Computer", "Fatima Noor"),
            ],
            "Grade 6": [
                (1, "08:00", "08:40", "Mathematics", "Bilal Ahmed"),
                (2, "08:40", "09:20", "English", "Ayesha Khan"),
                (3, "09:20", "10:00", "Science", "Bilal Ahmed"),
            ],
        }
        for class_name, _ in CLASSES:
            plan = plans[class_name]
            sec = sections[class_name]
            status, data = api.call("GET", f"/timetable/section/{sec['id']}")
            week = check(status, data, "timetable")
            existing = week.get("entries", []) if isinstance(week, dict) else items(week)
            have = {(e.get("weekday"), e.get("period_no")) for e in existing}
            for period_no, start, end, subject, teacher in plan:
                if (1, period_no) in have:
                    continue
                check(
                    *api.call(
                        "POST",
                        "/timetable",
                        {
                            "section_id": sec["id"],
                            "weekday": 1,
                            "period_no": period_no,
                            "start_time": start,
                            "end_time": end,
                            "subject_id": subjects[subject]["id"],
                            "staff_id": teachers[teacher]["id"],
                            "room": "Room 1" if class_name == "Grade 5" else "Room 2",
                        },
                    ),
                    "timetable entry",
                )
        print("Timetable: Monday periods 1-3 added for Grade 5 - A and Grade 6 - A")

    optional("timetable", timetable)

    # ---- exam + papers + marks + publish -------------------------------------
    def exams() -> None:
        status, data = api.call("GET", "/exams")
        rows = items(check(status, data, "exams"))
        exam = find(rows, name="First Term Exam (Demo)")
        if exam is None:
            exam = check(  # type: ignore[assignment]
                *api.call(
                    "POST",
                    "/exams",
                    {"session_id": session["id"], "name": "First Term Exam (Demo)"},
                ),
                "exam create",
            )
        status, data = api.call("GET", f"/exams/{exam['id']}/papers")
        papers = items(check(status, data, "exam papers"))
        for subject, marks in (("English", [42, 38, 45]), ("Mathematics", [40, 44, 36])):
            paper = next(
                (
                    p
                    for p in papers
                    if p.get("subject_id") == subjects[subject]["id"]
                    and p.get("section_id") == sections["Grade 5"]["id"]
                ),
                None,
            )
            if paper is None:
                paper = check(  # type: ignore[assignment]
                    *api.call(
                        "POST",
                        f"/exams/{exam['id']}/papers",
                        {
                            "section_id": sections["Grade 5"]["id"],
                            "subject_id": subjects[subject]["id"],
                            "exam_date": (today + timedelta(days=7)).isoformat(),
                            "start_time": "09:00",
                            "end_time": "11:00",
                            "total_marks": 50,
                            "pass_marks": 17,
                        },
                    ),
                    "exam paper",
                )
            if exam.get("is_published"):
                continue  # marks already entered and published on an earlier run
            status, data = api.call("GET", f"/exams/{exam['id']}/papers/{paper['id']}/marks")
            entries = check(status, data, "marks sheet").get("entries", [])  # type: ignore[attr-defined]
            demo = [e for e in entries if str(e.get("admission_no", "")).startswith("DEMO-")]
            check(
                *api.call(
                    "PUT",
                    f"/exams/{exam['id']}/papers/{paper['id']}/marks",
                    {
                        "entries": [
                            {"enrollment_id": e["enrollment_id"], "obtained_marks": m}
                            for e, m in zip(demo, marks, strict=False)
                        ],
                        # the sheet just read above: a save must name its load
                        "expected_entries": [
                            {
                                "enrollment_id": e["enrollment_id"],
                                "obtained_marks": e.get("obtained_marks"),
                                "is_absent": e.get("is_absent", False),
                            }
                            for e in demo[: len(marks)]
                        ],
                    },
                ),
                "marks save",
            )
        status, data = api.call("POST", f"/exams/{exam['id']}/publish")
        if status not in (200, 201, 409):
            check(status, data, "exam publish")
        print(
            "Exams: First Term Exam (Demo), English + Mathematics papers, marks entered, published"
        )

    optional("exams", exams)

    # ---- announcement ----------------------------------------------------------
    def announcement() -> None:
        status, data = api.call("GET", "/announcements")
        rows = items(check(status, data, "announcements"))
        if find(rows, title="Parents meeting on Saturday (Demo)") is None:
            check(
                *api.call(
                    "POST",
                    "/announcements",
                    {
                        "title": "Parents meeting on Saturday (Demo)",
                        "body": "Assalam-o-Alaikum. Parents are requested to attend the "
                        "parents meeting on Saturday at 10:00 AM in the school hall.",
                        "audience_type": "all",
                    },
                ),
                "announcement create",
            )
        print("Announcement: parents meeting notice published for everyone")

    optional("announcements", announcement)

    # ---- parent login for DEMO-001's guardian ----------------------------------
    def parent_login() -> None:
        detail = api.must("GET", f"/students/{students['DEMO-001']['id']}")
        guardians = detail.get("guardians", [])  # type: ignore[attr-defined]
        if not guardians:
            raise Skip("DEMO-001 has no guardian on record")
        gid = guardians[0]["id"]
        status, data = api.call("GET", f"/students/guardians/{gid}/login")
        state = check(status, data, "parent login state")
        if state.get("state") == "active":  # type: ignore[attr-defined]
            print(f"Parent login already active: {state.get('username')}")  # type: ignore[attr-defined]
            return
        created = check(
            *api.call(
                "POST",
                f"/students/guardians/{gid}/login",
                {"username": "demo.parent1"},
            ),
            "parent login create",
        )
        print("Parent login created for DEMO-001 guardian:")
        print(f"  username: {created.get('username', 'demo.parent1')}")  # type: ignore[attr-defined]
        temp = created.get("temporary_password") or created.get("temp_password")  # type: ignore[attr-defined]
        if temp:
            print(f"  one-time temporary password (change on first login): {temp}")

    optional("parent login", parent_login)

    print("\nDone. Demo data is ready; re-running this script is safe.")


if __name__ == "__main__":
    main()
