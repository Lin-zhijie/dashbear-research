import botUrl from "../assets/roles/king.png";
import bearUrl from "../assets/dashbear.png";
import React from "react";

interface IconProps {
  size?: number;
  className?: string;
}

const base = (size: number, className?: string) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  className,
  "aria-hidden": true as const,
});

export const MicrophoneIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <rect x="8.5" y="2" width="7" height="13" rx="3.5" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v4" />
  </svg>
);

export const SidebarToggleIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <rect x="3" y="3" width="18" height="18" rx="3" />
    <path d="M9 3v18" />
  </svg>
);

export const TerminalIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <rect x="2.5" y="4" width="19" height="16" rx="3" />
    <path d="m7 9 3 3-3 3m6 0h4" />
  </svg>
);

export const CopyIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <rect x="8" y="8" width="13" height="13" rx="3" />
    <path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1" />
  </svg>
);

export const SearchIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

export const RefreshIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
    <path d="M21 3v5h-5" />
  </svg>
);

export const CpuIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <rect x="6" y="6" width="12" height="12" rx="2" />
    <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 15h3M1 9h3M1 15h3" />
  </svg>
);

export const PlugIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <path d="M12 22v-5" />
    <path d="M9 8V2" />
    <path d="M15 8V2" />
    <path d="M18 8v4a6 6 0 0 1-12 0V8Z" />
  </svg>
);

export const WrenchIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z" />
  </svg>
);

export const SlidersIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <line x1="4" y1="6" x2="20" y2="6" />
    <circle cx="9" cy="6" r="2" />
    <line x1="4" y1="12" x2="20" y2="12" />
    <circle cx="15" cy="12" r="2" />
    <line x1="4" y1="18" x2="20" y2="18" />
    <circle cx="10" cy="18" r="2" />
  </svg>
);

export const BlocksIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
  </svg>
);

export const BookOpenIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2Z" />
    <path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7Z" />
  </svg>
);

export const ActivityIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <path d="M3 12h4l3-8 4 16 3-8h4" />
  </svg>
);

export const SettingsIcon: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
  </svg>
);

export const FolderIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z" />
  </svg>
);

export const ReportIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
    <path d="M14 2v6h6" />
    <path d="M8 17v-3" />
    <path d="M12 17v-5" />
    <path d="M16 17v-2" />
  </svg>
);

export const FileTextIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
    <path d="M14 2v6h6" />
    <path d="M8 13h8M8 17h5" />
  </svg>
);

export const FileIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
    <path d="M14 2v6h6" />
  </svg>
);

export const ChevronRightIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...base(size, className)}>
    <path d="m9 6 6 6-6 6" />
  </svg>
);

export const ChevronDownIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...base(size, className)}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);

export const ArrowLeftIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M19 12H5" />
    <path d="m12 19-7-7 7-7" />
  </svg>
);

export const ArrowRightIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M5 12h14" />
    <path d="m12 5 7 7-7 7" />
  </svg>
);

export const OutlineIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5" />
  </svg>
);

export const ListChecksIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="m3 7 2 2 4-4" />
    <path d="m3 17 2 2 4-4" />
    <path d="M13 6h8M13 12h8M13 18h8" />
  </svg>
);

export const GitBranchIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <circle cx="6" cy="6" r="2.5" />
    <circle cx="18" cy="6" r="2.5" />
    <circle cx="6" cy="18" r="2.5" />
    <path d="M6 8.5v7" />
    <path d="M18 8.5c0 4-3 5.5-12 5.5" />
  </svg>
);

export const ShieldFileIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
  </svg>
);

export function ModuleIcon({ name, size = 17 }: { name: string; size?: number }) {
  switch (name) {
    case "book":
      return <svg {...base(size)}><path d="M3 4v16m4-16v16m4-13v13m3-16 4-1 4 16-4 1Z" /></svg>;
    case "newspaper":
      return <svg {...base(size)}>
        <path d="M3 8v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V4H7v14a2 2 0 0 1-2 2M11 8h6m-6 8h6m-6-4h2m3 0h1" />
      </svg>;
    case "workflow":
      return <svg {...base(size)}>
        <rect x="2.7" y="3" width="7.5" height="7" rx="1.7" />
        <rect x="13.8" y="14" width="7.5" height="7" rx="1.7" />
        <path d="M6.5 10v4.5a3 3 0 0 0 3 3h4m-3-11H15a3 3 0 0 1 3 3v4" />
      </svg>;
    case "file-text":
      return <svg {...base(size)}>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
        <path d="M14 2v6h6" />
        <path d="M8 13h8M8 17h5" />
      </svg>;
    default:
      return <BlocksIcon size={size} />;
  }
}

export function BotIcon({ size = 21 }: IconProps) {
  return <img alt="" src={botUrl} width={size} height={size} />;
}

export const OverviewIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <rect x="3" y="3" width="7" height="9" rx="1.5" />
    <rect x="14" y="3" width="7" height="5" rx="1.5" />
    <rect x="14" y="12" width="7" height="9" rx="1.5" />
    <rect x="3" y="16" width="7" height="5" rx="1.5" />
  </svg>
);

export const SunIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
  </svg>
);

export const MoonIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z" />
  </svg>
);

export const ExternalLinkIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...base(size, className)}>
    <path d="M15 3h6v6" />
    <path d="M10 14 21 3" />
    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
  </svg>
);

export const CloseIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...base(size, className)}>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </svg>
);

export const PencilIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...base(size, className)}>
    <path d="m15 5 4 4M3 21l5-1L21 7a2.83 2.83 0 0 0-4-4L4 16Z" />
  </svg>
);

export const PinIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...base(size, className)}>
    <path d="M12 17v5" />
    <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6Z" />
  </svg>
);

export const GridIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </svg>
);

export const HistoryIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
    <path d="M12 7v5l3 2" />
  </svg>
);

export const UsersIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="3.5" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a3.5 3.5 0 0 1 0 6.75" />
  </svg>
);

export const PlusIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const ArrowUpIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M12 19V5" />
    <path d="m6 11 6-6 6 6" />
  </svg>
);

export const ArrowDownIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg {...base(size, className)}>
    <path d="M12 5v14" />
    <path d="m6 13 6 6 6-6" />
  </svg>
);

export const SparklesIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...base(size, className)}>
    <path d="m12 3-1.6 4.8L5.6 9.4l4.8 1.6L12 15.8l1.6-4.8 4.8-1.6-4.8-1.6Z" />
    <path d="M19 15v4M17 17h4" />
  </svg>
);

export const BrandMark: React.FC<{ size?: number }> = ({ size = 27 }) => (
  <img src={bearUrl} width={size} height={size} alt="" style={{ borderRadius: "50%", background: "#fff" }} />
);
