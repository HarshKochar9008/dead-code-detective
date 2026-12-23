import type { Integrations, Status } from "@dcd/contracts/browser";
import type { ReactNode } from "react";
import { useAction } from "../action.ts";
import { api } from "../api.ts";
import { useResource } from "../live.tsx";
import { reportHref } from "../route.ts";
import { useStatus } from "../status.ts";
import { DiscordMark, Out, SHARING_HREF, SetState } from "../sharing.tsx";
import { Button, Icon, Link, Loaded, Notice, Toast } from "../ui.tsx";

/** A short date range, such as 22 to 23 December 2026, or one day. */
export function nightOf(startedAt: string, endedAt: string | null): string {
  const from = new Date(startedAt);
  const to = new Date(endedAt ?? startedAt);
  const long = (date: Date) => date.toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
  if (from.toDateString() === to.toDateString()) return long(from);
  return `${from.getDate()} to ${long(to)}`;
}

function Card({ title, mark, state, children }: Readonly<{ title: string; mark: ReactNode; state: ReactNode; children: ReactNode }>) {
  return (
    <section aria-label={title} className="card flex flex-col gap-4 p-5">
      <header className="flex items-center gap-2.5">
        <span aria-hidden="true" className="text-muted">
          {mark}
        </span>
        <h2 className="flex-1">{title}</h2>
        {state}
      </header>
      {children}
    </section>
  );
}

/** To Setup check, where switching it on is explained. */
function SetUpLink() {
  return (
    <Link href={SHARING_HREF} className="inline-flex items-center gap-1 font-semibold">
      How to set it up
      <Icon name="arrow" />
    </Link>
  );
}

/** The channel the webhook posts to, opened in Discord. */
function DiscordWhere({ discord }: Readonly<{ discord: Integrations["discord"] }>) {
  if (!discord.on) return <SetUpLink />;
  if (!discord.channel) return null;
  return <Out href={discord.channel}>Open the channel in Discord</Out>;
}

/** Success is a toast in the corner; a failure stays on the card, where it can be read. */
function Said({ outcome, done }: Readonly<{ outcome: { ok: boolean; text: string } | undefined; done: string }>) {
  return (
    <>
      <Toast outcome={outcome?.ok ? outcome : undefined} text={done} />
      {outcome && !outcome.ok && (
        <p aria-live="polite" className="text-base text-critical-ink [overflow-wrap:anywhere]">
          Not done: {outcome.text}
        </p>
      )}
    </>
  );
}

/** The card's foot: the action on the left, help on the right. */
function Actions({ children, help }: Readonly<{ children: ReactNode; help: ReactNode }>) {
  return (
    <div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-3 pt-1">
      {children}
      <span className="flex flex-wrap gap-x-4 gap-y-1 text-sm">{help}</span>
    </div>
  );
}

function VoiceCard({ voice, shiftId }: Readonly<{ voice: Integrations["voice"]; shiftId: string | undefined }>) {
  const { busy, outcome, run } = useAction();
  return (
    <Card
      title="Voice report"
      mark={<Icon name="mic" size={20} />}
      state={<SetState on={voice.on} problem={voice.problem} words="Set up" />}
    >
      {voice.problem && <p className="text-critical-ink">{voice.problem}</p>}
      <p className="text-muted">
        {voice.on ? (
          <>
            Reads the Morning Report aloud with <strong className="text-ink">{voice.service}</strong>, and saves it beside the written report.
          </>
        ) : (
          "Reads the Morning Report aloud into a sound file."
        )}
      </p>
      <Said outcome={outcome} done="Voice note made" />
      <Actions help={voice.on ? null : <SetUpLink />}>
        <Button primary onClick={() => shiftId && void run(() => api.voiceNote(shiftId))} disabled={!voice.on || busy || !shiftId}>
          <Icon name="mic" />
          {busy ? "Making the voice note…" : "Make the voice note"}
        </Button>
      </Actions>
    </Card>
  );
}

function DiscordCard({ discord, shiftId }: Readonly<{ discord: Integrations["discord"]; shiftId: string | undefined }>) {
  const { busy, outcome, run } = useAction();
  return (
    <Card
      title="Discord"
      mark={<DiscordMark />}
      state={<SetState on={discord.on} problem={discord.problem} words="Webhook set up" />}
    >
      {discord.problem && <p className="text-critical-ink">{discord.problem}</p>}
      <p className="text-muted">Posts the Morning Report to your team’s channel, with the voice note if it was made.</p>
      {discord.channelProblem && <p className="text-sm text-muted">The channel is not known: {discord.channelProblem}.</p>}
      <Said outcome={outcome} done="Report posted to Discord" />
      <Actions help={<DiscordWhere discord={discord} />}>
        <Button primary onClick={() => shiftId && void run(() => api.postToDiscord(shiftId))} disabled={!discord.on || busy || !shiftId}>
          <Icon name="send" />
          {busy ? "Posting…" : "Post the report"}
        </Button>
      </Actions>
    </Card>
  );
}

/** The shift whose report is shared, with the way to read it first. */
function ShiftToShare({ shift }: Readonly<{ shift: Status["latestShift"] | undefined }>) {
  if (!shift) {
    return (
      <Notice tone="info" role="status">
        There is no report to share until a shift has run.
      </Notice>
    );
  }
  return (
    <p aria-label="Shift to share" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="text-muted">Sharing the shift of</span>
      <strong>{nightOf(shift.startedAt, shift.endedAt)}</strong>
      <Link href={reportHref(shift.id)} className="inline-flex items-center gap-1 font-semibold">
        Read the Morning Report
        <Icon name="arrow" />
      </Link>
    </p>
  );
}

/** Turns a Morning Report into a voice note, or posts it to Discord, as --voice-report and --discord-report do. */
export function IntegrationsScreen() {
  const integrations = useResource(api.integrations, "integrations");
  const shift = useStatus().data?.latestShift ?? undefined;
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="text-title font-extrabold tracking-[-0.025em]">Integrations</h1>
        <p className="text-muted">Share a Morning Report as a voice note, or post it to Discord.</p>
        <ShiftToShare shift={shift} />
      </header>
      <Loaded resource={integrations} what="the integrations">
        {({ voice, discord }) => (
          <div className="grid items-stretch gap-6 md:grid-cols-2">
            <VoiceCard voice={voice} shiftId={shift?.id} />
            <DiscordCard discord={discord} shiftId={shift?.id} />
          </div>
        )}
      </Loaded>
    </div>
  );
}
