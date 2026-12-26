import { isImeKey } from "../../ime.js";
import React, { useState } from "react";

interface TagInputProps {
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  ariaLabel?: string;
}

export const TagInput: React.FC<TagInputProps> = ({
  values,
  onChange,
  placeholder = "输入后按回车或逗号添加",
  ariaLabel,
}) => {
  const [draft, setDraft] = useState("");

  const commit = (raw: string) => {
    const parts = raw
      .split(/[,，\n]/)
      .map(s => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const merged = [...values];
    for (const part of parts) {
      if (!merged.includes(part) && merged.length < 50) {
        merged.push(part);
      }
    }
    onChange(merged);
    setDraft("");
  };

  return (
    <div className="db-g-tag-input">
      {values.map(tag => (
        <span key={tag} className="db-g-tag-chip">
          <span>{tag}</span>
          <button
            type="button"
            className="db-g-tag-remove"
            aria-label={`移除 ${tag}`}
            onClick={() => onChange(values.filter(item => item !== tag))}
          >
            ×
          </button>
        </span>
      ))}
      <input
        type="text"
        className="db-g-tag-field"
        aria-label={ariaLabel}
        placeholder={values.length === 0 ? placeholder : "继续添加…"}
        value={draft}
        onChange={e => {
          const val = e.target.value;
          if (/[,，]$/.test(val)) {
            commit(val);
          } else {
            setDraft(val);
          }
        }}
        onKeyDown={e => {
          if (isImeKey(e)) return;
          if (e.key === "Enter") {
            e.preventDefault();
            commit(draft);
          } else if (e.key === "Backspace" && draft === "" && values.length > 0) {
            onChange(values.slice(0, -1));
          }
        }}
        onBlur={() => {
          if (draft.trim()) commit(draft);
        }}
      />
    </div>
  );
};
