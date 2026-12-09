import type { ProviderEntry, ShellSnapshot, TeamRun, Thread } from "@chorus/core";
import { useId, type ReactNode } from "react";

import { Link } from "@/features/routing/Link";
import { navigate } from "@/features/routing/routes";
import { useActivityClock } from "@/features/shell/useActivityClock";
import { relativeAge } from "@/features/shell/activityTime";
import { needsYouItems, type NeedsYouItem } from "@/features/shell/needsYou";
import { RailIcon } from "@/features/shell/RailIcon";
import { GroupVoice, Voice } from "@/features/shell/Voice";
import { usePreferences } from "@/features/sync/usePreferences";
import { useTeamRun } from "@/features/sync/useTeamRun";
import { ariaKeyShortcuts } from "@/lib/keybindings";

import { finishedSince, workingNow, type FinishedItem } from "./todayModel";
import { TodayAside } from "./TodayAside";
import { useLastSeen } from "./useLastSeen";
import "./Today.css";

const DEFAULT_CUTOFF_PERCENT = 85;

function profileOf(shell: ShellSnapshot, thread: Thread): ProviderEntry | undefined {
  return shell.providers.find((entry) => entry.profile.id === thread.profileId);
}

/** The model a new thread would use: the first project's default, else the agent's first model. */
function defaultChoice(shell: ShellSnapshot, preferredProfile: string | null | undefined) {
  const usable = shell.providers.filter(
    ({ profile, status }) => profile.enabled && status?.installed && status.signedIn !== "no",
  );
  const entry =
    usable.find(({ profile }) => profile.id === shell.projects[0]?.defaultModel?.profileId) ??
    usable.find(({ profile }) => profile.id === preferredProfile) ??
    usable[0] ??
    shell.providers[0];
  const project = shell.projects[0];
  const wanted =
    project?.defaultModel?.profileId === entry?.profile.id ? project?.defaultModel?.model : null;
  const models = entry?.status?.models ?? [];
  const model = models.find(({ id }) => id === wanted) ?? models[0];
  return { entry, modelLabel: model?.label ?? wanted ?? entry?.profile.label ?? "Model" };
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="today-section" aria-labelledby={id}>
      <h2 className="today-section__head" id={id}>
        {title} <span className="today-section__count">{count}</span>
      </h2>
      <div className="today-card">{children}</div>
    </section>
  );
}

/**
 * One list item: a voice, a title that opens the thing, a line under it, and what is on the
 * right. The title is a button stretched over the whole row, so the row opens on a click anywhere
 * while the actions on the right stay their own buttons.
 */
function Item({
  lead,
  title,
  path,
  sub,
  trailing,
}: {
  lead: ReactNode;
  title: string;
  path: string;
  sub?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div className="today-item">
      {lead}
      <div className="today-item__text">
        <button className="today-item__title" type="button" onClick={() => navigate(path)}>
          {title}
        </button>
        {sub !== undefined && <div className="today-item__sub">{sub}</div>}
      </div>
      {trailing}
    </div>
  );
}

const threadPath = (thread: Thread) => "/t/" + encodeURIComponent(thread.id);
const runPath = (run: TeamRun) => "/team/" + encodeURIComponent(run.id);

function modelLine(shell: ShellSnapshot, thread: Thread): string {
  const label = profileOf(shell, thread)?.profile.label;
  return [label, thread.model.model].filter(Boolean).join(" · ");
}

function NeedsRow({ shell, item }: { shell: ShellSnapshot; item: NeedsYouItem }) {
  if (item.kind === "thread") {
    const { thread } = item;
    return (
      <Item
        lead={<Voice profile={profileOf(shell, thread)?.profile} size={32} />}
        title={thread.title || "Untitled thread"}
        path={threadPath(thread)}
        sub="Waiting for your approval or answer"
        trailing={
          <div className="today-item__actions">
            <button
              className="today-btn today-btn--secondary"
              type="button"
              aria-label={"Open " + (thread.title || "Untitled thread")}
              onClick={() => navigate(threadPath(thread))}
            >
              Open
            </button>
          </div>
        }
      />
    );
  }
  const { run } = item;
  const tasks = run.plan?.tasks.length ?? 0;
  const plan = item.kind === "plan";
  return (
    <Item
      lead={<GroupVoice icon="team" size={32} />}
      title={run.goal}
      path={runPath(run)}
      sub={
        plan
          ? tasks > 0
            ? "The plan is ready: " + tasks + (tasks === 1 ? " task" : " tasks")
            : "The plan is ready"
          : "The result is ready to merge"
      }
      trailing={
        <div className="today-item__actions">
          <button
            className="today-btn today-btn--secondary"
            type="button"
            aria-label={(plan ? "Review plan: " : "Review result: ") + run.goal}
            onClick={() => navigate(runPath(run))}
          >
            {plan ? "Review plan" : "Review result"}
          </button>
        </div>
      }
    />
  );
}

function RunSub({ run }: { run: TeamRun }) {
  const { data } = useTeamRun(run.id);
  const total = data?.run.plan?.tasks.length ?? run.plan?.tasks.length ?? 0;
  const merged = data?.tasks.filter((task) => task.status === "merged").length ?? 0;
  const busy = data?.tasks.filter((task) => task.status === "running").length ?? 0;
  const parts = [
    total > 0 ? merged + " of " + total + " merged" : "Planning",
    busy > 0 ? busy + (busy === 1 ? " agent working" : " agents working") : null,
  ].filter((part): part is string => part !== null);
  return <>{parts.join(" · ")}</>;
}

function FinishedRow({
  shell,
  item,
  now,
}: {
  shell: ShellSnapshot;
  item: FinishedItem;
  now: number;
}) {
  if (item.kind === "thread") {
    const { thread } = item;
    return (
      <Item
        lead={<Voice profile={profileOf(shell, thread)?.profile} size={32} />}
        title={thread.title || "Untitled thread"}
        path={threadPath(thread)}
        sub={modelLine(shell, thread)}
        trailing={
          <span className="today-item__time">{relativeAge(thread.updatedAt, now)} ago</span>
        }
      />
    );
  }
  const { run } = item;
  return (
    <Item
      lead={<GroupVoice icon="team" size={32} />}
      title={run.goal}
      path={runPath(run)}
      sub="Team run completed"
      trailing={<span className="today-item__time">{relativeAge(run.updatedAt, now)} ago</span>}
    />
  );
}

/** The question, the way to start work, then what needs the owner, what runs and what finished. */
export function Today({
  shell,
  newThread,
  newThreadShortcut,
}: {
  shell: ShellSnapshot;
  newThread(): void;
  newThreadShortcut: string;
}) {
  const headingId = useId();
  const now = useActivityClock();
  const lastSeen = useLastSeen();
  const { preferences } = usePreferences();
  const needs = needsYouItems(shell);
  const working = workingNow(shell);
  const finished = finishedSince(shell, lastSeen);
  const workingCount = working.threads.length + working.runs.length;
  const choice = defaultChoice(shell, preferences.defaultProfileId);
  const project = shell.projects[0];

  return (
    <section className="today" aria-labelledby={headingId}>
      <div className="today__grid">
        <div className="today__main">
          <h1 className="today__hero" id={headingId}>
            What do you want done?
          </h1>
          <div className="today-composer today-card">
            <button
              className="today-composer__input"
              type="button"
              aria-label="New thread: Describe a task, ask a question, or set a goal for a team"
              aria-keyshortcuts={ariaKeyShortcuts(newThreadShortcut)}
              onClick={newThread}
            >
              Describe a task, ask a question, or set a goal for a team
            </button>
            <div className="today-composer__row">
              <button className="today-pill" type="button" onClick={newThread}>
                Solo
                <RailIcon name="chevron" small />
              </button>
              <button className="today-pill" type="button" onClick={newThread}>
                {choice.entry && <Voice profile={choice.entry.profile} size={18} />}
                {choice.modelLabel}
                <RailIcon name="chevron" small />
              </button>
              {project && (
                <button className="today-pill" type="button" onClick={newThread}>
                  {"in " + project.name}
                  <RailIcon name="chevron" small />
                </button>
              )}
              <Link className="today-icon-btn" href="/timers" aria-label="Send later">
                <RailIcon name="clock" />
              </Link>
              <span className="today-spacer" />
              <button className="today-btn today-btn--primary" type="button" onClick={newThread}>
                Send
                <RailIcon name="send" small />
              </button>
            </div>
          </div>

          {needs.length > 0 && (
            <Section title="Needs you" count={needs.length}>
              {needs.map((item) => (
                <NeedsRow
                  key={(item.kind === "thread" ? item.thread.id : item.run.id) + item.kind}
                  shell={shell}
                  item={item}
                />
              ))}
            </Section>
          )}

          {workingCount > 0 && (
            <Section title="Working now" count={workingCount}>
              {working.threads.map((thread) => (
                <Item
                  key={thread.id}
                  lead={<Voice profile={profileOf(shell, thread)?.profile} size={32} />}
                  title={thread.title || "Untitled thread"}
                  path={threadPath(thread)}
                  sub={modelLine(shell, thread)}
                  trailing={
                    <span className="today-item__time">{relativeAge(thread.updatedAt, now)}</span>
                  }
                />
              ))}
              {working.runs.map((run) => (
                <Item
                  key={run.id}
                  lead={<GroupVoice icon="team" size={32} />}
                  title={run.goal}
                  path={runPath(run)}
                  sub={<RunSub run={run} />}
                  trailing={
                    <span className="today-item__time">{relativeAge(run.createdAt, now)}</span>
                  }
                />
              ))}
            </Section>
          )}

          {finished.length > 0 && (
            <Section title="Finished since you were last here" count={finished.length}>
              {finished.map((item) => (
                <FinishedRow
                  key={item.kind === "thread" ? item.thread.id : item.run.id}
                  shell={shell}
                  item={item}
                  now={now}
                />
              ))}
            </Section>
          )}
        </div>

        <TodayAside
          providers={shell.providers}
          cutoffPercent={preferences.teamDefaults?.usageCutoffPercent ?? DEFAULT_CUTOFF_PERCENT}
          now={now}
        />
      </div>
    </section>
  );
}
