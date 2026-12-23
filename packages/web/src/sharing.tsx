import type { Integrations } from "@dcd/contracts/browser";
import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { api } from "./api.ts";
import { useResource } from "./live.tsx";
import { Badge, Code, Icon, Loaded } from "./ui.tsx";

/** Help that lives elsewhere. Each opens in a new tab. */
const HELP = {
  kokoro: "https://github.com/remsky/Kokoro-FastAPI",
  kitten: "https://github.com/KittenML/KittenTTS",
  speech: "https://platform.openai.com/docs/guides/text-to-speech",
  webhooks: "https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks",
} as const;

/** Where Setup check explains the voice report and the Discord webhook. */
export const SHARING_HREF = "/setup#sharing";

/** A link out of the dashboard, marked as one. */
export function Out({ href, children }: Readonly<{ href: string; children: ReactNode }>) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-semibold">
      {children}
      <Icon name="external" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** Discord's own logo, in Discord's blue. The path is Simple Icons' (CC0). */
export function DiscordMark({ size = 20 }: Readonly<{ size?: number }>) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill="#5865F2">
      <path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" />
    </svg>
  );
}

export function SetState({ on, problem, words }: Readonly<{ on: boolean; problem: string | null; words: string }>) {
  if (problem) return <Badge tone="critical">Setting is wrong</Badge>;
  return on ? <Badge tone="success">{words}</Badge> : <Badge>Not set up</Badge>;
}

function Steps({ steps }: Readonly<{ steps: { key: string; text: ReactNode }[] }>) {
  return (
    <ol className="flex flex-col gap-2 text-muted">
      {steps.map(({ key, text }, place) => (
        <li key={key} className="flex gap-3">
          <span className="w-4 shrink-0 font-mono text-sm text-ink">{place + 1}.</span>
          <span className="min-w-0">{text}</span>
        </li>
      ))}
    </ol>
  );
}

/** One way to share: what it does when it is set up, and how to set it up when it is not. */
function Way({
  title,
  mark,
  setting,
  doing,
  steps,
  help,
}: Readonly<{ title: string; mark: ReactNode; setting: { on: boolean; problem: string | null }; doing: ReactNode; steps: ReactNode; help: ReactNode }>) {
  const ready = setting.on && !setting.problem;
  return (
    <li aria-label={title} className="flex flex-col gap-2 px-4 py-3">
      <header className="flex items-center gap-2.5">
        {mark}
        <h3 className="flex-1 text-base">{title}</h3>
        <SetState on={setting.on} problem={setting.problem} words="Set up" />
      </header>
      {setting.problem && <p className="text-sm text-critical-ink">{setting.problem}</p>}
      {ready ? (
        <p className="text-sm text-muted">{doing}</p>
      ) : (
        <div className="flex flex-col gap-2 text-sm">
          {steps}
          <p className="flex flex-wrap gap-x-4">{help}</p>
        </div>
      )}
    </li>
  );
}

function SharingWays({ voice, discord }: Readonly<Integrations>) {
  return (
    <ul className="card divide-y divide-line">
      <Way
        title="Discord"
        mark={<DiscordMark />}
        setting={discord}
        doing={
          discord.channel ? (
            <>
              Posts the report to your channel. <Out href={discord.channel}>Open the channel</Out>
            </>
          ) : (
            "Posts the report to your channel."
          )
        }
        steps={
          <Steps
            steps={[
              { key: "make", text: "In Discord: the channel’s settings, Integrations, Webhooks, New Webhook." },
              {
                key: "env",
                text: (
                  <>
                    Copy its address into <Code>.env</Code> as <Code>DISCORD_WEBHOOK_URL</Code>.
                  </>
                ),
              },
              { key: "restart", text: "Restart the API." },
            ]}
          />
        }
        help={<Out href={HELP.webhooks}>Webhook guide</Out>}
      />
      <Way
        title="Voice report"
        mark={<Icon name="mic" size={20} className="text-muted" />}
        setting={voice}
        doing={
          <>
            Reads the report aloud with <strong className="text-ink">{voice.service}</strong>.
          </>
        }
        steps={
          <Steps
            steps={[
              {
                key: "run",
                text: (
                  <>
                    Run a speech service: a local <Out href={HELP.kokoro}>Kokoro</Out> or <Out href={HELP.kitten}>KittenTTS</Out>, or OpenAI&rsquo;s.
                  </>
                ),
              },
              {
                key: "env",
                text: (
                  <>
                    Put its address in <Code>.env</Code> as <Code>VOICE_URL</Code>.
                  </>
                ),
              },
              { key: "restart", text: "Restart the API." },
            ]}
          />
        }
        help={<Out href={HELP.speech}>Speech guide</Out>}
      />
    </ul>
  );
}

/** Whether the report can be shared to Discord and read aloud, on Setup check. */
export function SharingSetup() {
  const integrations = useResource(api.integrations, "integrations");
  const here = useRef<HTMLElement>(null);
  useEffect(() => {
    if (globalThis.location.hash === "#sharing") here.current?.scrollIntoView?.();
  }, []);
  return (
    <section ref={here} id="sharing" aria-label="Sharing" className="flex scroll-mt-6 flex-col gap-3">
      <h2>Sharing</h2>
      <Loaded resource={integrations} what="the integrations">
        {(found) => <SharingWays voice={found.voice} discord={found.discord} />}
      </Loaded>
    </section>
  );
}
