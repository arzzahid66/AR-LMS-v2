"""A parent's own phone alerts (Web Push subscribe / unsubscribe / status).

Why this lives in core, not in a module: `push_subscriptions` is one generic
table per login (app.core.push) and features push to parents —
attendance alerts, live-class reminders, chat and announcements — but the only subscribe
surface used to be inside the attendance module (module `attendance` + flag
`attendance_alerts` + `parent_portal`). A school piloting live classes or
chat without attendance alerts queued parent pushes with no way for the
parent to subscribe, so every row ended `no_phone`. This is the parent
counterpart of app.staff_alerts, sharing its gate (`push.PUSH_FEATURES`)
so the two surfaces cannot drift apart; the attendance "mute present"
setting stays in the attendance module, gated by its own pair.

Gating: subscribing needs `parent_portal` plus ANY whole (module, flag)
push pair on — checked as pairs, so a flag left on while its module is off
does not open the surface. Status and unsubscribe stay reachable for any
parent login even with every feature off, so turning a feature (or the
portal) off never strands a phone a parent cannot remove; the senders
recheck eligibility at send time either way. Status `enabled` means "this
login may turn alerts on now", so the UI never offers a Turn on the API
would refuse; with `enabled` false but `phones` above zero it shows the
turn-off card instead. `mute_available` says the attendance pair (and the
portal) is on, i.e. the mute-present switch means something here.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy import text

from app.core import push
from app.core.csvfile import NO_STORE
from app.core.parents import FLAG as PARENT_FLAG
from app.core.rbac import Access, require_parent
from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED, ApiError
from app.core.tenancy import CurrentTenantDB


async def _no_store(response: Response) -> None:
    response.headers.update(NO_STORE)


router = APIRouter(
    prefix="/api/v1/parent/alerts",
    tags=["parent"],
    dependencies=[Depends(_no_store)],
    responses={
        **TENANT_ERRORS,
        **UNAUTHORIZED,
        403: {"model": ApiError, "description": "Not a parent, or phone alerts are off"},
        409: {"model": ApiError, "description": "Alerts are not set up on the server"},
    },
)

Parent = Annotated[Access, Depends(require_parent)]


class AlertSettings(BaseModel):
    enabled: bool  # this login may subscribe now: a push pair + parent_portal are on
    sending_configured: bool
    public_key: str | None  # the browser's applicationServerKey (base64url)
    mute_present: bool  # the parent's own attendance setting (see mute_available)
    mute_available: bool  # attendance pair + parent_portal on: the mute switch applies
    phones: int  # this login's phones that are turned on


class PhoneIn(BaseModel):
    # no constraints here: a validation error would echo the values back
    endpoint: str = ""
    p256dh: str = ""
    auth: str = ""


class PhoneOff(BaseModel):
    endpoint: str = ""


class Phones(BaseModel):
    phones: int


@router.get("", operation_id="getMyAlertSettings")
async def get_my_alert_settings(
    request: Request, db: CurrentTenantDB, access: Parent
) -> AlertSettings:
    gate = await push.push_gate(db.session)
    portal = PARENT_FLAG in gate.flags
    muted: bool = (
        await db.session.execute(
            text("SELECT mute_present_alerts FROM users WHERE id = :u"), {"u": access.user_id}
        )
    ).scalar_one()
    key = push.public_key()
    return AlertSettings(
        enabled=portal and gate.any_on,
        sending_configured=key is not None,
        public_key=key,
        mute_present=muted,
        mute_available=portal and ("attendance", "attendance_alerts") in gate.on,
        phones=await push.count_phones(db.session, access.user_id, request.state.token_version),
    )


@router.put(
    "/phone",
    operation_id="turnOnMyAlerts",
    responses={422: {"model": ApiError, "description": "Not a supported push subscription"}},
)
async def turn_on_my_alerts(
    body: PhoneIn, request: Request, db: CurrentTenantDB, access: Parent
) -> Phones:
    """Safe to repeat (call it on app start while the browser has a subscription). The phone
    leaves whatever other login in this school had it."""
    gate = await push.push_gate(db.session)
    if PARENT_FLAG not in gate.flags or not gate.any_on:
        raise HTTPException(status_code=403, detail="phone alerts are not enabled")
    if push.public_key() is None:
        raise HTTPException(status_code=409, detail="alerts are not set up yet")
    if not push.allowed_endpoint(body.endpoint) or not push.valid_keys(body.p256dh, body.auth):
        raise HTTPException(status_code=422, detail="this browser's push service is not supported")
    n = await push.add_phone(
        db.session,
        access.user_id,
        request.state.token_version,
        body.endpoint,
        body.p256dh,
        body.auth,
    )
    return Phones(phones=n)


@router.post("/phone/off", operation_id="turnOffMyAlerts", status_code=204)
async def turn_off_my_alerts(body: PhoneOff, db: CurrentTenantDB, access: Parent) -> Response:
    """Own device only, and reachable even when every feature is off, so a phone
    can always be removed. Another login's phone is untouched."""
    await push.drop_phone(db.session, body.endpoint, only_user=access.user_id)
    return Response(status_code=204)
