import { SignOutForm } from "@/components/sign-out-form";
import { notFound } from "next/navigation";
import { AuthPage } from "@/components/auth/auth-page";
import { ChangePasswordForm } from "@/components/auth/change-password-form";
import { Button } from "@/components/ui/button";
import { requireUser, sessionOwner } from "@/lib/auth/api";
import { logout } from "@/lib/auth/actions";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { LanguageSwitcher } from "@/components/language-switcher";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

// API mode. A first-login user (must_change_password) is sent here from every signed-in page and
// can do nothing else but change the password or sign out.
export default async function ChangePasswordPage() {
  if (!isApiMode()) notFound();
  const t = await getServerT();
  const locale = await getServerLocale();
  const school = await getCurrentTenant();
  const me = await requireUser("/change-password", { allowMustChange: true });

  return (
    <AuthPage
      school={school}
      title={t("auth.change.title")}
      description={me.must_change_password ? t("auth.change.firstLogin") : undefined}
      footer={
        <SignOutForm action={logout} owner={await sessionOwner(me.id)}>
          <Button type="submit" variant="outline" className="w-full">
            {t("shell.signOut")}
          </Button>
        </SignOutForm>
      }
    >
      <ChangePasswordForm username={me.username} />
      {/* A first-login user who cannot read the hint must be able to switch
          language here, not sign out and start again. */}
      <div className="mt-4 flex justify-center">
        <LanguageSwitcher locale={locale} />
      </div>
      {me.must_change_password ? null : (
        <a href="/home" className="mt-2 flex min-h-11 items-center justify-center text-sm underline underline-offset-4">
          {t("auth.home.title")}
        </a>
      )}
    </AuthPage>
  );
}
