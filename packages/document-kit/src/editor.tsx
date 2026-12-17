import React from "react";
import { useSplitScroll } from "./split-scroll.js";
import { MarkdownReader, type ImageLoader } from "./reader.js";

export type DocumentMode = "preview" | "edit" | "split";

export function DocumentModes({ mode, change, prefix }: {
  mode: DocumentMode; change: (mode: DocumentMode) => void; prefix?: string;
}) {
  return <div className="db-seg">
    {([["preview", "预览"], ["edit", "编辑"], ["split", "双栏"]] as const).map(([value, label]) =>
      <button type="button" key={value} data-file-mode={prefix ? undefined : value} aria-pressed={mode === value}
        data-testid={prefix ? prefix + "-mode-" + value : undefined}
        className={mode === value ? "db-seg-btn is-active active" : "db-seg-btn"} onClick={() => change(value)}>{label}</button>)}
  </div>;
}

type TextEditorProps = Omit<React.ComponentPropsWithRef<"textarea">, "onChange" | "value"> & {
  value: string;
  onChange: (value: string) => void;
  onSave?: () => void;
};

export function TextEditor({ onChange, onSave, onKeyDown, className = "db-textarea", ...props }: TextEditorProps) {
  return <textarea {...props} className={className} onChange={event => onChange(event.currentTarget.value)}
    onKeyDown={event => {
      onKeyDown?.(event);
      if (onSave && !event.defaultPrevented && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (!props.readOnly && !props.disabled && !event.repeat) onSave();
      }
    }} />;
}

export function MarkdownEditor({ path, workspaceRoot, mode, text, onChange, onSave, placeholder, loadImage,
  active = true, prefix, previewClass, onClick }: {
  path: string;
  workspaceRoot?: string;
  mode: DocumentMode;
  text: string;
  onChange: (text: string) => void;
  onSave: () => void;
  placeholder?: string;
  loadImage: ImageLoader;
  active?: boolean;
  prefix?: string;
  previewClass?: string;
  onClick?: React.MouseEventHandler<HTMLDivElement>;
}) {
  const preview = React.useRef<HTMLDivElement>(null);
  const setEditor = useSplitScroll(mode, preview);
  const deferred = React.useDeferredValue(text);
  return <div data-document-path={path} className="db-document-editor" data-mode={mode}>
    {mode !== "preview" && <TextEditor ref={setEditor} data-testid={prefix && prefix + "-editor"}
      aria-label={"编辑 " + path} value={text} onChange={onChange} onSave={onSave} placeholder={placeholder} />}
    {mode !== "edit" && <div ref={preview} className={previewClass} data-testid={prefix && prefix + "-preview"}>
      {deferred.trim() ? <MarkdownReader workspaceRoot={workspaceRoot} path={path} text={deferred} visible={active} loadImage={loadImage} onClick={onClick} />
        : <div className="db-empty">{placeholder}</div>}
    </div>}
  </div>;
}
