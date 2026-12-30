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

Gating: subscribing needs a push-producing feature on for the school —
(module `lms` + flag `lms_live_classes`) or (module `attendance` + flag
`attendance_alerts`) — checked as pairs, so a flag left on while its module
is off does not open the surface. Status and unsubscribe stay reachable for
any staff login even with both features off, so turning a feature off never
strands a phone a teacher cannot remove; the senders recheck eligibility at
send time either way. An inactive staff record may read status and
unsubscribe, but not subscribe. Status `enabled` means "this login may turn
alerts on now" (a pair is on AND the staff record is active), so the UI
never offers a Turn on the API would refuse; with `enabled` false but
`phones` above zero it shows the turn-off card instead.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy import text

from app.core import push
from app.core.csvfile import NO_STORE
from app.core.flags import enabled_flags
from app.core.rbac import DENIED, OwnStaff, require_staff
from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED, ApiError
from app.core.tenancy import CurrentTenantDB

# (module, flag) pairs that send Web Push to staff logins today. A new
# staff-push feature adds its pair here; nothing else changes.
PUSH_FEATURES = (("lms", "lms_live_classes"), ("attendance", "attendance_alerts"))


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

Mine = Annotated[OwnStaff, Depends(require_staff)]


class StaffAlertSettings(BaseModel):
    enabled: bool  # this login may subscribe now: a (module, flag) pair is on and staff is active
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


async def _enabled(db: CurrentTenantDB) -> bool:
    """True when at least one (module, flag) push pair is fully on."""
    modules = set(
        (
            await db.session.execute(
                text(
                    "SELECT module_key FROM tenant_modules"
                    " WHERE enabled AND module_key = ANY(:keys)"
                ),
                {"keys": [module for module, _ in PUSH_FEATURES]},
            )
        ).scalars()
    )
    flags = set(await enabled_flags(db.session))
    return any(module in modules and flag in flags for module, flag in PUSH_FEATURES)


def _me(db: CurrentTenantDB) -> UUID:
    if db.user_id is None:  # unreachable: require_staff already authenticated the caller
        raise HTTPException(status_code=403, detail=DENIED)
    return db.user_id


@router.get("", operation_id="getMyStaffAlertSettings")
async def get_my_staff_alert_settings(
    request: Request, db: CurrentTenantDB, own: Mine
) -> StaffAlertSettings:
    key = push.public_key()
    return StaffAlertSettings(
        enabled=own.active and await _enabled(db),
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
    if not own.active or not await _enabled(db):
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
