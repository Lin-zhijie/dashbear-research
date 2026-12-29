import React from "react";
import { MarkdownReader, MarkdownView, type ImageLoader, type prepareMarkdown } from "./reader.js";

export type DocumentMode = "preview" | "edit";

function ModeIcon({ mode }: { mode: DocumentMode }) {
  return mode === "preview" ? (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  ) : (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** 统一的 Markdown 单按钮模式切换：默认预览，点一下切到编辑，再点一下切回预览。 */
export function DocumentModes({
  mode,
  change,
  prefix,
  disabled,
  editLabel = "编辑",
  previewLabel = "预览",
}: {
  mode: DocumentMode;
  change: (mode: DocumentMode) => void;
  prefix?: string;
  disabled?: boolean;
  editLabel?: string;
  previewLabel?: string;
}) {
  const editing = mode === "edit";
  const next: DocumentMode = editing ? "preview" : "edit";
  const label = editing ? previewLabel : editLabel;
  return (
    <button
      type="button"
      disabled={disabled}
      data-file-mode={prefix ? undefined : next}
      data-doc-mode={mode}
      aria-pressed={editing}
      data-testid={prefix ? prefix + "-mode-toggle" : undefined}
      title={editing ? "切换回预览" : "切换到编辑"}
      className={editing ? "db-doc-mode-toggle is-editing" : "db-doc-mode-toggle"}
      onClick={() => change(next)}
    >
      <ModeIcon mode={mode} />
      <span>{label}</span>
    </button>
  );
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

/** 全站复用的 Markdown 预览/编辑模块：支持工作区图片解析（loadImage）或纯文本/被动渲染（无 loadImage）。 */
export function MarkdownEditor({
  path,
  workspaceRoot,
  mode,
  text,
  onChange,
  onSave,
  placeholder,
  emptyState,
  loadImage,
  prepared,
  passive = false,
  active = true,
  disabled,
  maxLength,
  spellCheck,
  prefix,
  className,
  textareaClass,
  previewClass,
  previewTestId,
  proseClass = "db-prose",
  previewFooter,
  previewTitle,
  onPreviewDoubleClick,
  onClick,
}: {
  path: string;
  workspaceRoot?: string;
  mode: DocumentMode;
  text: string;
  onChange: (text: string) => void;
  onSave?: () => void;
  placeholder?: string;
  emptyState?: React.ReactNode;
  loadImage?: ImageLoader;
  prepared?: ReturnType<typeof prepareMarkdown>;
  passive?: boolean;
  active?: boolean;
  disabled?: boolean;
  maxLength?: number;
  spellCheck?: boolean;
  prefix?: string;
  className?: string;
  textareaClass?: string;
  previewClass?: string;
  previewTestId?: string;
  proseClass?: string;
  previewFooter?: React.ReactNode;
  previewTitle?: string;
  onPreviewDoubleClick?: React.MouseEventHandler<HTMLDivElement>;
  onClick?: React.MouseEventHandler<HTMLDivElement>;
}) {
  const deferred = React.useDeferredValue(text);
  const rootClass = className ? `db-document-editor ${className}` : "db-document-editor";
  return (
    <div data-document-path={path} className={rootClass} data-mode={mode}>
      {mode === "edit" ? (
        <TextEditor
          data-testid={prefix ? prefix + "-editor" : undefined}
          aria-label={"编辑 " + path}
          className={textareaClass}
          value={text}
          disabled={disabled}
          maxLength={maxLength}
          spellCheck={spellCheck}
          onChange={onChange}
          onSave={onSave}
          placeholder={placeholder}
        />
      ) : (
        <div
          className={previewClass}
          data-testid={previewTestId ?? (prefix ? prefix + "-preview" : undefined)}
          title={previewTitle}
          onDoubleClick={onPreviewDoubleClick}
        >
          {deferred.trim() ? (
            loadImage ? (
              prepared ? (
                <MarkdownReader workspaceRoot={workspaceRoot} path={path} prepared={prepared} visible={active} loadImage={loadImage} onClick={onClick} />
              ) : (
                <MarkdownReader workspaceRoot={workspaceRoot} path={path} text={deferred} visible={active} loadImage={loadImage} onClick={onClick} />
              )
            ) : (
              <MarkdownView passive={passive} className={proseClass} text={deferred} onClick={onClick} />
            )
          ) : (
            emptyState ?? <div className="db-empty">{placeholder}</div>
          )}
          {previewFooter}
        </div>
      )}
    </div>
  );
}
