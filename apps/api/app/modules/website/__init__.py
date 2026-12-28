"""website module: school website + online admissions v1 (Phase 3).

Gated by module `website` and feature flag `school_website` (both must
be on; pilot-first). The public page on the school's own host/slug
shows its name, logo and colours from branding plus office-edited
headline/about/contact and the admissions window; the no-account
inquiry form (honeypot, rate limits, privacy consent) feeds an office
inbox (new/contacted/converted/rejected + note; converting creates no
student row in v1). Permissions website.view / website.manage, office
only and school-wide. It reads the core branding tables with SQL and
imports nothing from other modules.
"""

from app.core.modules import Module
from app.modules.website import office, public

router = office.router

module = Module(key="website", router=router)
# No-login routes: mounted by app.main at /api/v1/website behind the
# public module + flag guards (certificate verification precedent).
public_router = public.router
