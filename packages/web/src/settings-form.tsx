import type { Settings } from "@dcd/contracts/browser";
import { type ReactNode, type SubmitEvent, useCallback, useEffect, useState } from "react";
import { api, errorText } from "./api.ts";
import { Badge, Button, Code, Notice } from "./ui.tsx";

/** GitHub's page for a new token, with the three permissions the crew needs already chosen. */
const GITHUB_TOKEN_PAGE = "https://github.com/settings/personal-access-tokens/new?contents=write&pull_requests=write&metadata=read";
const DEFAULT_VENDOR = "anthropic";

type Secret = Settings["secrets"][number];

function SecretBadge({ secret }: Readonly<{ secret: Secret | undefined }>) {
  if (!secret?.set) return <Badge>Not set</Badge>;
  return <Badge tone="success">{secret.ending ? `Set · ends in …${secret.ending}` : "Set"}</Badge>;
}

function SecretField({ label, secret, value, onChange, help }: Readonly<{ label: string; secret: Secret | undefined; value: string; onChange: (value: string) => void; help: ReactNode }>) {
  const id = `secret-${secret?.name ?? label}`;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="font-semibold">
          {label}
        </label>
        <SecretBadge secret={secret} />
      </div>
      <input
        id={id}
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={secret?.set ? "Paste a new one to replace it" : "Paste it here"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="field font-mono"
      />
      <p className="text-sm text-muted">{help}</p>
    </div>
  );
}

/** Splits MODEL into its vendor and model name. */
function partsOfModel(model: string | null): { vendor: string; name: string } {
  const at = model?.indexOf(":") ?? -1;
  if (!model || at < 1) return { vendor: DEFAULT_VENDOR, name: "" };
  return { vendor: model.slice(0, at), name: model.slice(at + 1) };
}

function KeysForm({ settings, onSaved }: Readonly<{ settings: Settings; onSaved: (message: string) => void }>) {
  const start = partsOfModel(settings.model);
  const [vendor, setVendor] = useState(start.vendor);
  const [name, setName] = useState(start.name);
  const [vendorKey, setVendorKey] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const keyName = settings.vendors.find((each) => each.vendor === vendor)?.keyName ?? "";
  const secretOf = (wanted: string) => settings.secrets.find((secret) => secret.name === wanted);
  const model = name.trim() === "" ? null : `${vendor}:${name.trim()}`;
  const changed = model !== settings.model || vendorKey.trim() !== "" || githubToken.trim() !== "";

  function save(event: SubmitEvent) {
    event.preventDefault();
    const secrets: Record<string, string> = {};
    if (vendorKey.trim() !== "") secrets[keyName] = vendorKey.trim();
    if (githubToken.trim() !== "") secrets.GITHUB_TOKEN = githubToken.trim();
    setSaving(true);
    setError(undefined);
    api.saveSettings({ ...(model !== null && model !== settings.model && { model }), secrets }).then(
      ({ message }) => {
        setSaving(false);
        setVendorKey("");
        setGithubToken("");
        onSaved(message);
      },
      (failure: unknown) => {
        setSaving(false);
        setError(failure);
      },
    );
  }

  return (
    <form onSubmit={save} className="card flex flex-col gap-5 p-5">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="model-vendor" className="font-semibold">
            AI vendor
          </label>
          <select id="model-vendor" value={vendor} onChange={(event) => setVendor(event.target.value)} className="field">
            {settings.vendors.map((each) => (
              <option key={each.vendor} value={each.vendor}>
                {each.vendor}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="model-name" className="font-semibold">
            Model
          </label>
          <input id="model-name" placeholder="claude-sonnet-5-5" spellCheck={false} value={name} onChange={(event) => setName(event.target.value)} className="field font-mono" />
        </div>
      </div>
      <SecretField
        label={`${vendor} API key`}
        secret={secretOf(keyName)}
        value={vendorKey}
        onChange={setVendorKey}
        help={
          <>
            Saved as <Code>{keyName}</Code>. The Investigator and the Auditor use it.
          </>
        }
      />
      <SecretField
        label="GitHub token"
        secret={secretOf("GITHUB_TOKEN")}
        value={githubToken}
        onChange={setGithubToken}
        help={
          <>
            For draft pull requests. It needs Contents: write, Pull requests: write and Metadata: read.{" "}
            <a href={GITHUB_TOKEN_PAGE} target="_blank" rel="noreferrer" className="text-brand-ink underline underline-offset-2">
              Make one on GitHub
            </a>
          </>
        }
      />
      {error !== undefined && (
        <Notice tone="critical" role="alert">
          Not saved. {errorText(error)}
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button primary type="submit" disabled={saving || !changed}>
          {saving ? "Saving…" : "Save"}
        </Button>
        <p className="text-sm text-muted">
          Saved in <Code>.env</Code> on this computer only. A saved key is never shown again.
        </p>
      </div>
    </form>
  );
}

/** The model, its key and the GitHub token, saved from the dashboard into .env. After a save, the setup check runs again. */
export function KeysSetup({ onSaved }: Readonly<{ onSaved: () => void }>) {
  const [settings, setSettings] = useState<Settings | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [saved, setSaved] = useState<string | null>(null);
  const load = useCallback(() => {
    api.settings().then(setSettings, setError);
  }, []);
  useEffect(load, [load]);
  const afterSave = (message: string) => {
    setSaved(message);
    load();
    onSaved();
  };
  return (
    <section aria-label="Keys" className="flex flex-col gap-3">
      <h2>Keys</h2>
      {error !== undefined && (
        // Not an alert: the setup check above already announces an API that cannot be reached.
        <Notice tone="critical">
          Could not read the keys. {errorText(error)}
        </Notice>
      )}
      {saved && (
        <Notice tone="info" role="status">
          {saved}
        </Notice>
      )}
      {settings && !settings.editable && (
        <Notice tone="info">
          This dashboard shows the fakes, so keys are not saved here. Edit <Code>.env</Code> instead.
        </Notice>
      )}
      {settings?.editable && <KeysForm key={settings.model ?? ""} settings={settings} onSaved={afterSave} />}
    </section>
  );
}
