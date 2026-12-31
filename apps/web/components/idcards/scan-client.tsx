"use client";

import { useLocale, useT } from "@/components/locale-provider";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { formatDateTime } from "@/lib/format";
import { scanCard } from "@/lib/idcards/actions";
import type { CardBranchChoice } from "@/lib/idcards/pickers";
import {
  normalizeManualCode,
  personNoKey,
  scanAccepted,
  scanHeadlineKey,
  scanResultKey,
  type Direction,
  type ScanLogItem,
  type ScanOut,
} from "@/lib/idcards/rules";
import { cn } from "@/lib/utils";

// BarcodeDetector is not in TypeScript's DOM lib yet (Chrome/Android).
type DetectedBarcode = { rawValue: string };
type BarcodeDetectorLike = { detect: (source: CanvasImageSource) => Promise<DetectedBarcode[]> };
type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

const detectorCtor = (): BarcodeDetectorCtor | null =>
  (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector ?? null;

type RecentScan = { key: string; scan: ScanOut };

/**
 * The gate screen: branch + big Entry/Exit toggle, camera QR scan where the
 * browser supports BarcodeDetector + getUserMedia, typed gate code always.
 * Camera permission denied / unsupported falls back to the code, plainly.
 * A scan result stays big and plain; recent scans list below.
 */
export function ScanClient({ branches, initialScans }: { branches: CardBranchChoice[]; initialScans: ScanLogItem[] }) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [direction, setDirection] = useState<Direction>("entry");
  const [code, setCode] = useState("");
  const [last, setLast] = useState<ScanOut | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [recent, setRecent] = useState<RecentScan[]>([]);
  const [pending, startScan] = useTransition();
  const [camera, setCamera] = useState<"off" | "starting" | "on" | "denied" | "unsupported" | "stopped">("off");
  const [online, setOnline] = useState(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const busyRef = useRef(false);
  const lastTokenRef = useRef<{ token: string; at: number }>({ token: "", at: 0 });
  // The scan loop reads the latest branch/direction without restarting.
  const gateRef = useRef({ branchId, direction });
  useEffect(() => {
    gateRef.current = { branchId, direction };
  }, [branchId, direction]);

  // Offline is said plainly at the gate: nothing is queued or cached here, a
  // scan either reaches the school's server now or it is not recorded.
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  const submit = useCallback(
    (input: { token?: string; manualCode?: string }) => {
      const gate = gateRef.current;
      if (!gate.branchId) {
        setError(t("id.err.branch"));
        return;
      }
      if (busyRef.current) return;
      // No connection: fail plainly and at once. The previous result is
      // cleared so it can never be mistaken for this card's scan, and the
      // typed code stays for the retry. Nothing is stored for later.
      if (!navigator.onLine) {
        setLast(null);
        setError(t("id.err.offlineScan"));
        return;
      }
      busyRef.current = true;
      setError(undefined);
      startScan(async () => {
        try {
          const answer = await scanCard({ branchId: gate.branchId, direction: gate.direction, ...input });
          if ("scan" in answer) {
            setLast(answer.scan);
            setError(undefined);
            setRecent((rows) => [{ key: `${answer.scan.scanned_at}-${rows.length}`, scan: answer.scan }, ...rows].slice(0, 10));
            if (input.manualCode) setCode("");
          } else {
            setLast(null);
            setError(answer.error);
          }
        } catch {
          // The action itself never answered (connection dropped on the way):
          // say so plainly instead of leaving the last result on screen.
          setLast(null);
          setError(t("id.err.scanLost"));
        } finally {
          busyRef.current = false;
        }
      });
    },
    [t],
  );

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCamera((state) => (state === "on" || state === "starting" ? "off" : state));
  }, []);

  useEffect(() => stopCamera, [stopCamera]);

  const startCamera = async () => {
    if (camera === "starting" || camera === "on") return; // a double tap must not leak a second stream
    const Detector = detectorCtor();
    if (!Detector || !navigator.mediaDevices?.getUserMedia) {
      setCamera("unsupported");
      return;
    }
    setCamera("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        // 720p is plenty for a printed QR and kinder to a gate phone's battery.
        video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      // Screen lock / another app taking the camera ends the track: say so
      // plainly instead of leaving a frozen frame that scans nothing.
      stream.getVideoTracks().forEach((track) =>
        track.addEventListener("ended", () => {
          if (streamRef.current === stream) {
            streamRef.current = null;
            setCamera("stopped");
          }
        }),
      );
      setCamera("on");
      // The video element mounts with the "on" state; attach next frame.
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => undefined);
        }
      });
      const detector = new Detector({ formats: ["qr_code"] });
      const loop = async () => {
        if (!streamRef.current) return;
        const video = videoRef.current;
        if (video && video.readyState >= 2 && !busyRef.current && document.visibilityState === "visible") {
          try {
            const found = await detector.detect(video);
            const token = found[0]?.rawValue?.trim();
            // The same card held in view scans once; the API also dedupes.
            if (token && (token !== lastTokenRef.current.token || Date.now() - lastTokenRef.current.at > 3000)) {
              lastTokenRef.current = { token, at: Date.now() };
              submit({ token });
            }
          } catch {
            // A frame that cannot be read is not an error: keep scanning.
          }
        }
        if (streamRef.current) setTimeout(loop, 350);
      };
      void loop();
    } catch {
      setCamera("denied");
    }
  };

  const directionButton = (value: Direction, label: string) => (
    <button
      type="button"
      aria-pressed={direction === value}
      onClick={() => setDirection(value)}
      className={cn(
        "min-h-16 flex-1 rounded-xl border px-4 py-3 text-lg font-bold transition-colors",
        direction === value
          ? "border-primary bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground"
          : "bg-background hover:bg-muted",
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col gap-4">
      {!online ? (
        <p role="alert" data-testid="scan-offline" className="rounded-xl bg-warning px-4 py-3 text-base font-semibold text-warning-foreground">
          {t("id.offline")}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id="id-scan-branch" label={t("id.branch")} hint={t("id.scanBranchHint")}>
          <select
            value={branchId}
            onChange={(e) => setBranchId(e.target.value)}
            className={fieldClass}
            {...fieldAria("id-scan-branch", undefined)}
          >
            <option value="">{t("id.branchPick")}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </FormField>
      </div>

      <div className="flex gap-3" role="group" aria-label={t("id.direction")}>
        {directionButton("entry", t("id.entry"))}
        {directionButton("exit", t("id.exit"))}
      </div>

      {last ? (
        <div
          role="status"
          data-testid="scan-result"
          className={cn(
            // Sticky: the verdict stays in view while the camera below it is framed for the next card.
            "sticky top-2 z-10 rounded-xl border-s-4 p-4 shadow-sm",
            scanAccepted(last.result)
              ? "border-s-success-foreground bg-success text-success-foreground"
              : "border-s-danger-foreground bg-danger text-danger-foreground",
          )}
        >
          <p className="text-xl font-bold leading-tight">{t(scanHeadlineKey(last.result))}</p>
          <p className="mt-1 font-semibold">
            <bdi>{last.person_name}</bdi>
            <span className="font-normal">
              {" · "}
              {t(personNoKey(last.person_type), { no: last.person_no })}
              {last.class_name
                ? ` · ${last.class_name}${last.section_name ? ` · ${last.section_name}` : ""}`
                : ""}
              {" · "}
              {t(last.direction === "entry" ? "id.entry" : "id.exit")}
              {" · "}
              {formatDateTime(last.scanned_at, locale)}
            </span>
          </p>
        </div>
      ) : null}
      <FormAlert message={error} />

      <section aria-label={t("id.camera")} className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-sm">
        <h2 className="text-base font-semibold">{t("id.camera")}</h2>
        <p className="text-sm text-muted-foreground">{t("id.cameraHint")}</p>
        {camera === "on" ? (
          <>
            <video
              ref={videoRef}
              playsInline
              muted
              aria-label={t("id.camera")}
              className="aspect-[4/3] max-h-[60dvh] w-full rounded-lg bg-black object-cover"
            />
            <Button type="button" variant="outline" className="min-h-14 w-full text-base font-bold sm:w-auto sm:px-6" onClick={stopCamera}>
              {t("id.cameraStop")}
            </Button>
          </>
        ) : (
          <Button
            type="button"
            disabled={camera === "starting"}
            className="min-h-14 w-full text-base font-bold sm:w-auto sm:px-6"
            onClick={() => void startCamera()}
          >
            {t("id.cameraStart")}
          </Button>
        )}
        {camera === "stopped" ? (
          <p role="alert" className="text-sm font-medium text-danger-foreground">
            {t("id.cameraStopped")}
          </p>
        ) : null}
        {camera === "denied" ? (
          <p role="alert" className="text-sm font-medium text-danger-foreground">
            {t("id.cameraDenied")}
          </p>
        ) : null}
        {camera === "unsupported" ? (
          <p role="alert" className="text-sm font-medium text-danger-foreground">
            {t("id.cameraUnsupported")}
          </p>
        ) : null}
      </section>

      <form
        className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (normalizeManualCode(code).length < 6) {
            setError(t("id.err.code"));
            return;
          }
          submit({ manualCode: code });
        }}
      >
        <h2 className="text-base font-semibold">{t("id.manual")}</h2>
        <FormField id="id-scan-code" label={t("id.manualCode")} hint={t("id.manualHint")}>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            dir="ltr"
            autoComplete="off"
            autoCapitalize="characters"
            placeholder="AB2C-3DEF-45"
            className={cn(fieldClass, "font-mono text-lg tracking-widest")}
            {...fieldAria("id-scan-code", undefined)}
          />
        </FormField>
        <Button type="submit" disabled={pending} className="min-h-14 w-full px-6 text-base font-bold sm:w-auto">
          {pending ? t("id.scanning") : t("id.manualBtn")}
        </Button>
      </form>

      <section aria-label={t("id.recent")} className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("id.recent")}</h2>
        {recent.length === 0 && initialScans.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("id.noRecent")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {recent.map(({ key, scan }) => (
              <li key={key} data-testid="recent-scan" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border bg-card p-3 shadow-sm">
                <span className="min-w-0 flex-1 basis-40">
                  <span className="block break-words font-semibold">
                    <bdi>{scan.person_name}</bdi>
                  </span>
                  <span className="block text-sm text-muted-foreground">
                    {t(scan.direction === "entry" ? "id.entry" : "id.exit")}
                    {" · "}
                    {formatDateTime(scan.scanned_at, locale)}
                  </span>
                </span>
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-xs font-medium",
                    scanAccepted(scan.result) ? "bg-green-100 text-green-900" : "bg-amber-100 text-amber-900",
                  )}
                >
                  {t(scanResultKey(scan.result))}
                </span>
              </li>
            ))}
            {initialScans.slice(0, Math.max(0, 10 - recent.length)).map((scan) => (
              <li key={scan.id} data-testid="recent-scan" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border bg-card p-3 shadow-sm">
                <span className="min-w-0 flex-1 basis-40">
                  <span className="block break-words font-semibold">
                    <bdi>{scan.person_name}</bdi>
                  </span>
                  <span className="block text-sm text-muted-foreground">
                    {t(scan.direction === "entry" ? "id.entry" : "id.exit")}
                    {" · "}
                    {t(scan.method === "qr" ? "id.method.qr" : "id.method.manual")}
                    {" · "}
                    {formatDateTime(scan.scanned_at, locale)}
                  </span>
                </span>
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-xs font-medium",
                    scanAccepted(scan.result) ? "bg-green-100 text-green-900" : "bg-amber-100 text-amber-900",
                  )}
                >
                  {t(scanResultKey(scan.result))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
