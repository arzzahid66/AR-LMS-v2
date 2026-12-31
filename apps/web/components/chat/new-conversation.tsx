"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { initialAuthState } from "@/lib/auth/form-state";
import {
  addChatParticipants,
  createChatGroup,
  removeChatParticipant,
  searchChatPeople,
} from "@/lib/chat/actions";
import { orLost } from "@/lib/chat/offline";
import {
  createKind,
  togglePicked,
  type ChatParticipant,
  type PickedPerson,
} from "@/lib/chat/rules";
import { cn } from "@/lib/utils";

// Office "New conversation": search parents (by parent / child / class),
// teachers, or a class/section; pick one person, several (custom group),
// or broadcast to a whole class's parents/teachers. Chips are removable;
// the API re-validates every person and the branch scope.

type Tab = "parents" | "teachers" | "classes";
type Item = Awaited<ReturnType<typeof searchChatPeople>>[number];
type ClassPick = { class_id: string; section_id: string | null; name: string; parent_count: number };

const inputCls =
  "min-h-11 w-full rounded-xl border bg-background px-3 py-2.5 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring";

function SearchBox({
  tab,
  onResults,
}: {
  tab: Tab;
  onResults: (items: Item[]) => void;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    const id = setTimeout(() => {
      void searchChatPeople(q, tab)
        .then((items) => {
          if (seq.current === mine) onResults(items);
        })
        .catch(() => {
          if (seq.current === mine) onResults([]);
        });
    }, 300);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, tab]);
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      <span className="sr-only">
        {t(tab === "parents" ? "chat.new.searchParents" : tab === "teachers" ? "chat.new.searchTeachers" : "chat.new.searchClass")}
      </span>
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t(
          tab === "parents"
            ? "chat.new.searchParents"
            : tab === "teachers"
              ? "chat.new.searchTeachers"
              : "chat.new.searchClass",
        )}
        className={inputCls}
        data-testid="chat-new-search"
      />
    </label>
  );
}

export function NewConversationForm() {
  const t = useT();
  const [tab, setTab] = useState<Tab>("parents");
  const [items, setItems] = useState<Item[]>([]);
  const [picked, setPicked] = useState<PickedPerson[]>([]);
  const [classPick, setClassPick] = useState<ClassPick | null>(null);
  const [audience, setAudience] = useState<"parents" | "teachers">("parents");
  const [state, formAction, pending] = useActionState(
    orLost(t, createChatGroup),
    initialAuthState,
  );
  const kind = createKind({
    classPicked: classPick !== null,
    audience,
    people: picked.length,
  });
  const ready = classPick !== null || picked.length > 0;
  const tabs: { key: Tab; label: string }[] = [
    { key: "parents", label: t("chat.new.tabParents") },
    { key: "teachers", label: t("chat.new.tabTeachers") },
    { key: "classes", label: t("chat.new.tabClass") },
  ];
  return (
    <form action={formAction} className="flex flex-col gap-4" data-testid="chat-new-form">
      <input type="hidden" name="kind" value={kind} />
      <input
        type="hidden"
        name="participants"
        value={JSON.stringify(picked.map((p) => ({ user_id: p.user_id, kind: p.kind })))}
      />
      <input type="hidden" name="class_id" value={classPick?.class_id ?? ""} />
      <input type="hidden" name="section_id" value={classPick?.section_id ?? ""} />
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
          {state.error}
        </p>
      ) : null}
      <p className="text-sm text-muted-foreground">{t("chat.officeStartHint")}</p>
      <div className="flex flex-wrap gap-2" role="tablist" aria-label={t("chat.new")}>
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => {
              setTab(item.key);
              setItems([]);
            }}
            className={cn(
              "flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold",
              tab === item.key
                ? "border-primary bg-primary text-primary-foreground"
                : "bg-background hover:bg-muted",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      <SearchBox tab={tab} onResults={setItems} />
      <p className="text-xs text-muted-foreground">{t("chat.new.searchHint")}</p>

      {picked.length > 0 || classPick ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold">
            {t("chat.new.selected", { count: String(picked.length + (classPick ? 1 : 0)) })}
          </p>
          <ul className="flex flex-wrap gap-2">
            {classPick ? (
              <li>
                <button
                  type="button"
                  onClick={() => setClassPick(null)}
                  aria-label={t("chat.new.removePerson", { name: classPick.name })}
                  className="flex min-h-11 items-center gap-2 rounded-full border border-primary bg-primary/10 px-3.5 text-sm font-semibold"
                >
                  <bdi>{classPick.name}</bdi>
                  <span aria-hidden="true">×</span>
                </button>
              </li>
            ) : null}
            {picked.map((person) => (
              <li key={person.user_id}>
                <button
                  type="button"
                  onClick={() => setPicked((prev) => togglePicked(prev, person))}
                  aria-label={t("chat.new.removePerson", { name: person.name })}
                  className="flex min-h-11 items-center gap-2 rounded-full border border-primary bg-primary/10 px-3.5 text-sm font-semibold"
                >
                  <bdi>{person.name}</bdi>
                  <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {classPick ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-semibold">{classPick.name}</legend>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["parents", t("chat.new.classParents")],
                ["teachers", t("chat.new.classTeachers")],
              ] as const
            ).map(([value, label]) => (
              <label
                key={value}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3.5 text-sm font-medium",
                  audience === value && "border-primary bg-primary text-primary-foreground",
                )}
              >
                <input
                  type="radio"
                  name="audience"
                  value={value}
                  checked={audience === value}
                  onChange={() => setAudience(value)}
                  className="size-4 accent-current"
                />
                {label}
                {value === "parents" ? (
                  <span>({t("chat.new.parentsCount", { count: String(classPick.parent_count) })})</span>
                ) : null}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      <ul className="flex max-h-80 flex-col gap-2 overflow-y-auto pe-1" data-testid="chat-new-results">
        {items.length === 0 ? (
          <li className="rounded-xl border bg-card px-3.5 py-3 text-sm text-muted-foreground">
            {t("chat.new.noResults")}
          </li>
        ) : (
          items.map((item, index) => {
            const isClass = item.kind === "class" || item.kind === "section";
            const selected = isClass
              ? classPick?.class_id === item.class_id &&
                classPick?.section_id === (item.section_id ?? null)
              : picked.some((p) => p.user_id === item.user_id);
            return (
              <li key={`${item.kind}-${item.user_id ?? item.class_id}-${item.section_id ?? ""}-${index}`}>
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    if (isClass && item.class_id) {
                      setClassPick(
                        selected
                          ? null
                          : {
                              class_id: item.class_id,
                              section_id: item.section_id,
                              name: item.name,
                              parent_count: item.parent_count,
                            },
                      );
                    } else if (item.user_id) {
                      setPicked((prev) =>
                        togglePicked(prev, {
                          user_id: item.user_id!,
                          kind: item.kind === "teacher" ? "teacher" : "parent",
                          name: item.name,
                          subtitle: item.subtitle,
                        }),
                      );
                    }
                  }}
                  className={cn(
                    "flex min-h-11 w-full items-center gap-3 rounded-xl border bg-card p-3 text-start shadow-sm hover:bg-muted",
                    selected && "border-primary bg-primary/5 ring-1 ring-inset ring-primary/35",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary bg-[image:var(--primary-gradient)] text-base font-bold text-primary-foreground"
                  >
                    {item.name.trim().charAt(0).toUpperCase() || "?"}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-semibold">
                      <bdi>{item.name}</bdi>
                    </span>
                    <span className="truncate text-sm text-muted-foreground">
                      <bdi>
                        {isClass
                          ? t("chat.new.parentsCount", { count: String(item.parent_count) })
                          : item.subtitle}
                      </bdi>
                    </span>
                  </span>
                  {selected ? <span aria-hidden="true" className="font-bold text-primary">✓</span> : null}
                </button>
              </li>
            );
          })
        )}
      </ul>

      <label className="flex flex-col gap-1 text-sm font-medium">
        {t("chat.new.title")}
        <input name="title" maxLength={120} placeholder={t("chat.new.titlePlaceholder")} className={inputCls} />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t("chat.new.firstMessage")}
        <textarea
          name="first_message"
          rows={3}
          maxLength={2000}
          placeholder={t("chat.new.firstPlaceholder")}
          className={inputCls}
        />
      </label>
      {!ready ? (
        <p className="text-sm text-muted-foreground">
          {t(tab === "classes" ? "chat.new.pickClass" : "chat.new.pickPerson")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending || !ready} className="min-h-11 self-start min-w-44">
        {pending ? t("chat.new.creating") : t("chat.new.create")}
      </Button>
    </form>
  );
}

/** Office member manager inside a group thread: list, remove, search-add. */
export function ParticipantsManager({
  conversationId,
  participants,
}: {
  conversationId: string;
  participants: ChatParticipant[];
}) {
  const t = useT();
  const [tab, setTab] = useState<"parents" | "teachers">("parents");
  const [items, setItems] = useState<Item[]>([]);
  const [addState, addAction, addPending] = useActionState(orLost(t, addChatParticipants), initialAuthState);
  const [removeState, removeAction, removePending] = useActionState(
    orLost(t, removeChatParticipant),
    initialAuthState,
  );
  const activeIds = new Set(participants.filter((p) => p.is_active).map((p) => p.user_id));
  return (
    <section className="flex flex-col gap-3 rounded-2xl border bg-card p-4" data-testid="chat-participants">
      <h2 className="text-base font-semibold">
        {t("chat.group.membersTitle")} · {t("chat.group.members", { count: String(activeIds.size) })}
      </h2>
      {removeState.error || addState.error ? (
        <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
          {removeState.error ?? addState.error}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1.5">
        {participants.map((person) => (
          <li
            key={person.user_id}
            className="flex min-h-11 flex-wrap items-center gap-2 rounded-xl border px-3 py-1.5"
          >
            <span className={cn("min-w-0 flex-1 truncate font-medium", !person.is_active && "text-muted-foreground line-through")}>
              <bdi>{person.name}</bdi>
            </span>
            <span className="text-xs text-muted-foreground">
              {t(
                person.kind === "parent"
                  ? "chat.new.tabParents"
                  : person.kind === "teacher"
                    ? "chat.kind.teacher"
                    : "chat.kind.office",
              )}
            </span>
            {person.is_active ? (
              <form action={removeAction}>
                <input type="hidden" name="conversation_id" value={conversationId} />
                <input type="hidden" name="user_id" value={person.user_id} />
                <input type="hidden" name="return_to" value={`/admin/chat/${conversationId}`} />
                <Button type="submit" variant="outline" disabled={removePending} className="min-h-11">
                  {t("chat.group.removeMember")}
                </Button>
              </form>
            ) : (
              <span className="text-xs text-muted-foreground">{t("chat.group.removed")}</span>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-semibold">{t("chat.group.addMember")}</p>
        <div className="flex flex-wrap gap-2">
          {(["parents", "teachers"] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => {
                setTab(key);
                setItems([]);
              }}
              className={cn(
                "flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold",
                tab === key ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
              )}
            >
              {t(key === "parents" ? "chat.new.tabParents" : "chat.new.tabTeachers")}
            </button>
          ))}
        </div>
        <SearchBox tab={tab} onResults={setItems} />
        <ul className="flex max-h-56 flex-col gap-2 overflow-y-auto pe-1">
          {items
            .filter((item) => item.user_id && !activeIds.has(item.user_id))
            .slice(0, 12)
            .map((item, index) => (
              <li
                key={`${item.user_id}-${index}`}
                className="flex min-h-11 items-center gap-3 rounded-xl border px-3 py-1.5"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">
                    <bdi>{item.name}</bdi>
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    <bdi>{item.subtitle}</bdi>
                  </span>
                </span>
                <form action={addAction}>
                  <input type="hidden" name="conversation_id" value={conversationId} />
                  <input type="hidden" name="user_id" value={item.user_id ?? ""} />
                  <input type="hidden" name="kind" value={item.kind === "teacher" ? "teacher" : "parent"} />
                  <input type="hidden" name="return_to" value={`/admin/chat/${conversationId}`} />
                  <Button type="submit" variant="outline" disabled={addPending} className="min-h-11">
                    {t("chat.group.add")}
                  </Button>
                </form>
              </li>
            ))}
        </ul>
      </div>
    </section>
  );
}
