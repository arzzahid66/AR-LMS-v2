"use client";

import { useT } from "@/components/locale-provider";
import { startTransition, useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { Avatar } from "@/components/students/bits";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { initialAuthState } from "@/lib/auth/form-state";
import { removeStudentPhoto, uploadStudentPhoto } from "@/lib/students/actions";
import { photoFileError, studentPhotoUrl } from "@/lib/students/photo";

/**
 * Round student photo, or the initials badge when there is no photo (or the
 * photo cannot load). Bytes come from our same-origin proxy route; the API
 * checks students.view + branch and never hands out a public/signed URL.
 */
export function StudentAvatar({
  studentId,
  name,
  hasPhoto,
  size = "md",
  version = 0,
}: {
  studentId: string;
  name: string;
  hasPhoto: boolean;
  size?: "md" | "lg";
  /** Bump after save/remove so the browser refetches instead of showing the old photo. */
  version?: number;
}) {
  const srcKey = `${studentId}:${version}`;
  const [failedKey, setFailedKey] = useState<string | null>(null);
  if (!hasPhoto || failedKey === srcKey) return <Avatar name={name} size={size} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- authorised proxy bytes, no-store
    <img
      src={`${studentPhotoUrl(studentId)}${version ? `?v=${version}` : ""}`}
      alt=""
      onError={() => setFailedKey(srcKey)}
      className={`shrink-0 rounded-full border object-cover shadow-[var(--shadow-xs)] ${size === "lg" ? "size-14" : "size-10"}`}
    />
  );
}

/**
 * Student photo card on the profile: big preview, choose → preview → save,
 * and remove behind a plain two-step ask. View-only staff see the photo and
 * the "no photo yet" line, no controls (the API also refuses their writes).
 */
export function StudentPhotoCard({
  studentId,
  name,
  hasPhoto,
  canManage,
}: {
  studentId: string;
  name: string;
  hasPhoto: boolean;
  canManage: boolean;
}) {
  const t = useT();
  const [saveState, saveAction, saving] = useActionState(uploadStudentPhoto, initialAuthState);
  const [removeState, removeAction, removing] = useActionState(removeStudentPhoto, initialAuthState);
  const [preview, setPreview] = useState<string | null>(null);
  // Kept in state: React resets the file input after a server action, so a
  // refused save (e.g. 503 storage not set up) must still be retryable.
  const [file, setFile] = useState<File | null>(null);
  const [localError, setLocalError] = useState<string | undefined>();
  const [asking, setAsking] = useState(false);
  const [version, setVersion] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  // After a save/remove the server re-renders with the new has_photo; clear
  // the picked file + preview and refetch the avatar bytes. Render-phase
  // adjustment (React docs pattern) instead of an effect.
  const [handled, setHandled] = useState<{ save: object; remove: object } | null>(null);
  if (handled?.save !== saveState || handled?.remove !== removeState) {
    const first = handled === null;
    setHandled({ save: saveState, remove: removeState });
    if (!first && (saveState.done || removeState.done)) {
      setPreview(null);
      setFile(null);
      setAsking(false);
      setVersion((v) => v + 1);
    }
  }
  useEffect(() => {
    if ((saveState.done || removeState.done) && fileRef.current) fileRef.current.value = "";
  }, [saveState, removeState]);

  const onPick = () => {
    const pickedFile = fileRef.current?.files?.[0] ?? null;
    const problem = pickedFile ? photoFileError(pickedFile) : null;
    setLocalError(problem ? t(problem) : undefined);
    setFile(pickedFile && !problem ? pickedFile : null);
    setPreview(pickedFile && !problem ? URL.createObjectURL(pickedFile) : null);
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const problem = photoFileError(file);
    if (problem || !file) {
      setLocalError(t(problem ?? "acd.photo.errPick"));
      return;
    }
    const fd = new FormData();
    fd.set("student_id", studentId);
    fd.set("photo", file);
    startTransition(() => saveAction(fd));
  };

  return (
    <Card className="flex flex-col gap-3">
      <CardTitle>{t("acd.photo.title")}</CardTitle>
      <div className="flex flex-wrap items-center gap-4">
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element -- local preview of the picked file
          <img
            src={preview}
            alt={t("acd.photo.preview")}
            className="size-24 shrink-0 rounded-full border object-cover shadow-[var(--shadow-card)]"
          />
        ) : hasPhoto ? (
          <span className="[&>img]:size-24 [&>span]:size-24 [&>span]:text-2xl">
            <StudentAvatar studentId={studentId} name={name} hasPhoto={hasPhoto} size="lg" version={version} />
          </span>
        ) : (
          <span className="[&>span]:size-24 [&>span]:text-2xl">
            <Avatar name={name} size="lg" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="break-words font-medium">{name}</p>
          {!hasPhoto && !preview ? <p className="text-sm text-muted-foreground">{t("acd.photo.none")}</p> : null}
          {canManage ? <p className="text-sm text-muted-foreground">{t("acd.photo.hint")}</p> : null}
          {preview ? (
            <p role="status" className="text-sm font-medium text-warning-foreground">{t("acd.photo.unsaved")}</p>
          ) : null}
        </div>
      </div>
      <FormAlert message={localError ?? saveState.error ?? removeState.error} />
      {saveState.done ? (
        <p role="status" className="text-sm text-success-foreground">{t("acd.photo.saved")}</p>
      ) : null}
      {removeState.done ? (
        <p role="status" className="text-sm text-success-foreground">{t("acd.photo.removed")}</p>
      ) : null}
      {canManage ? (
        <>
          <form onSubmit={onSubmit} noValidate className="flex flex-col gap-2">
            <input type="hidden" name="student_id" value={studentId} />
            <div className="flex flex-col gap-1 text-sm font-medium">
              <span>{t("acd.photo.pick")}</span>
              {/* Custom button: the native file button text follows the
                  browser language, not the school language. */}
              <div className="flex min-h-11 flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => fileRef.current?.click()}
                >
                  {t("acd.photo.chooseFile")}
                </Button>
                <span className="min-w-0 break-all text-sm font-normal text-muted-foreground">
                  {file ? file.name : t("acd.photo.noFile")}
                </span>
              </div>
              <input
                ref={fileRef}
                type="file"
                name="photo"
                accept="image/jpeg,image/png,image/webp"
                onChange={onPick}
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
              />
            </div>
            <div>
              <Button type="submit" disabled={saving || !file} className="min-h-11">
                {saving ? t("sch.saving") : t("acd.photo.save")}
              </Button>
            </div>
          </form>
          {hasPhoto ? (
            asking ? (
              <form action={removeAction} className="flex flex-col gap-2 rounded-xl bg-warning p-3 text-sm text-warning-foreground">
                <input type="hidden" name="student_id" value={studentId} />
                <p>{t("acd.photo.removeAsk")}</p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button type="submit" variant="destructive" disabled={removing} className="min-h-11 whitespace-normal">
                    {removing ? t("sch.saving") : t("acd.photo.removeYes")}
                  </Button>
                  <Button type="button" variant="outline" className="min-h-11 text-foreground" onClick={() => setAsking(false)}>
                    {t("common.cancel")}
                  </Button>
                </div>
              </form>
            ) : (
              <div>
                <Button type="button" variant="outline" className="min-h-11" onClick={() => setAsking(true)}>
                  {t("acd.photo.remove")}
                </Button>
              </div>
            )
          ) : null}
        </>
      ) : null}
    </Card>
  );
}
