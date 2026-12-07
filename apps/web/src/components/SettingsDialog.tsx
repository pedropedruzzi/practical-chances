import { useEffect, useState } from 'react';
import { DEFAULT_PARAMS, hashParams, type TrapParams } from '@practical-chances/core';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Switch } from '@/components/ui/switch.tsx';
import { controller } from '@/engine/controller.ts';
import { useEngine } from '@/state/engine.ts';
import { bytes } from '@/lib/format.ts';
import { useT } from '@/i18n/index.ts';
import { LanguageSelect } from '@/components/LanguageSelect.tsx';

export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const settings = useEngine((s) => s.settings);
  const updateParams = useEngine((s) => s.updateParams);
  const updateSettings = useEngine((s) => s.updateSettings);
  const [storage, setStorage] = useState<Awaited<ReturnType<typeof controller.storage>> | null>(null);
  const [deleting, setDeleting] = useState(false);
  const t = useT();

  useEffect(() => {
    if (open) void controller.storage().then(setStorage);
  }, [open, deleting]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t.settings.title}</DialogTitle>
          <DialogDescription>{t.settings.description}</DialogDescription>
        </DialogHeader>
        <section className="flex items-center gap-2 text-sm">
          <h3 className="font-medium">{t.settings.language}</h3>
          <LanguageSelect />
        </section>
        <section className="space-y-2 text-sm">
          <h3 className="font-medium">{t.settings.storage}</h3>
          <div className="text-muted-foreground">
            {t.settings.downloaded} <b className="text-foreground">{storage ? bytes(storage.assetsBytes) : '…'}</b>
            {storage?.usage !== undefined && (
              <>
                {' '}
                · {t.settings.siteStorage(bytes(storage.usage), bytes(storage.quota ?? 0))}
              </>
            )}
            {storage?.persisted !== undefined && <> · {t.settings.persistent(storage.persisted)}</>}
          </div>
          <Button
            variant="destructive"
            size="sm"
            disabled={deleting}
            onClick={async () => {
              setDeleting(true);
              await controller.deleteAssets();
              setDeleting(false);
            }}
          >
            {t.settings.deleteResources}
          </Button>
        </section>
        <section className="space-y-2 text-sm">
          <h3 className="font-medium">{t.settings.board}</h3>
          <label className="flex items-center gap-2">
            <Switch checked={settings.showBestArrow} onCheckedChange={(v) => updateSettings({ showBestArrow: v })} /> {t.settings.bestArrow}
          </label>
          <label className="flex items-center gap-2">
            <Switch checked={settings.showMaiaArrows} onCheckedChange={(v) => updateSettings({ showMaiaArrows: v })} /> {t.settings.maiaArrows}
          </label>
        </section>
        <section className="space-y-2 text-sm">
          <div className="flex items-center">
            <h3 className="font-medium">{t.settings.parameters}</h3>
            <span className="ml-2 font-mono text-xs text-muted-foreground">hash {hashParams(settings.params)}</span>
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => updateSettings({ params: { ...DEFAULT_PARAMS } })}>
              {t.settings.restoreDefaults}
            </Button>
          </div>
          <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
            {(Object.keys(DEFAULT_PARAMS) as Array<keyof TrapParams>).map((key) => (
              <ParamRow key={key} name={key} value={settings.params[key]} onCommit={(v) => updateParams({ [key]: v } as Partial<TrapParams>)} />
            ))}
          </div>
        </section>
      </DialogContent>
    </Dialog>
  );
}

function ParamRow({ name, value, onCommit }: { name: keyof TrapParams; value: number | null; onCommit: (v: number | null) => void }) {
  const t = useT();
  const [text, setText] = useState(value === null ? '' : String(value));
  useEffect(() => setText(value === null ? '' : String(value)), [value]);
  const commit = () => {
    if (name === 'sf_threads' && text.trim() === '') return onCommit(null);
    const v = Number(text);
    if (text.trim() !== '' && Number.isFinite(v) && v !== value) onCommit(v);
    else setText(value === null ? '' : String(value));
  };
  return (
    <label className="flex items-center gap-2 py-0.5" title={t.settings.paramHelp[name]}>
      <span className="flex-1 font-mono text-xs">{name}</span>
      <input
        className="h-7 w-24 rounded-md border bg-background px-2 text-right text-xs tabular-nums"
        value={text}
        placeholder={name === 'sf_threads' ? t.settings.auto : undefined}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </label>
  );
}
