import { useEffect, useRef, useState } from 'react';
import {
  Braces,
  FileArchive,
  FileCode,
  FileQuestion,
  FileText,
  FileType,
  Film,
  Globe,
  Image,
  LoaderCircle,
  Music,
  Palette,
  Radio,
  type LucideIcon,
} from 'lucide-react';
import type { ResourceKind } from '../shared/types';

interface BrandMarkProps {
  size?: number;
  className?: string;
}

/** The hand-drawn LINKHOUND mark: an amber tile carrying a padlock whose keyhole is a chain. */
export function BrandMark({ size = 40, className = '' }: BrandMarkProps) {
  return (
    <svg
      className={`brand-mark ${className}`}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="2" y="2" width="44" height="44" rx="14" fill="#F2B35B" />
      <rect
        x="2.75"
        y="2.75"
        width="42.5"
        height="42.5"
        rx="13.25"
        stroke="#FFF7E8"
        strokeOpacity="0.36"
        strokeWidth="1.5"
      />
      <path
        d="M17.2 21.5V17.4C17.2 13.56 20.24 10.5 24 10.5C27.76 10.5 30.8 13.56 30.8 17.4V21.5"
        stroke="#0F3D33"
        strokeWidth="3.6"
        strokeLinecap="round"
      />
      <rect x="12.4" y="20.6" width="23.2" height="18.2" rx="6.1" fill="#0F3D33" />
      <path
        d="M15.6 23.5C17 22.2 18.7 21.6 20.6 21.6H27.4"
        stroke="#F8EFDC"
        strokeOpacity="0.2"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <rect
        x="17.4"
        y="26.3"
        width="8.5"
        height="7.2"
        rx="3.6"
        stroke="#F8F1E3"
        strokeWidth="1.9"
      />
      <rect
        x="22.1"
        y="26.3"
        width="8.5"
        height="7.2"
        rx="3.6"
        stroke="#F8F1E3"
        strokeWidth="1.9"
      />
    </svg>
  );
}

const KIND_ICONS: Record<ResourceKind, LucideIcon> = {
  image: Image,
  video: Film,
  audio: Music,
  stream: Radio,
  style: Palette,
  script: FileCode,
  font: FileType,
  document: FileText,
  api: Braces,
  archive: FileArchive,
  other: FileQuestion,
};

export function KindIcon({ kind, size = 20 }: { kind: ResourceKind; size?: number }) {
  const Icon = KIND_ICONS[kind] ?? FileQuestion;
  return <Icon size={size} strokeWidth={1.8} aria-hidden="true" />;
}

export function Spinner({
  size = 16,
  className = '',
}: {
  size?: number;
  className?: string;
}) {
  return (
    <LoaderCircle
      size={size}
      className={`spin ${className}`.trim()}
      strokeWidth={2}
      aria-hidden="true"
    />
  );
}

interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  indeterminate?: boolean;
  disabled?: boolean;
  testId?: string;
  className?: string;
}

export function Checkbox({
  checked,
  onChange,
  label,
  indeterminate = false,
  disabled = false,
  testId,
  className = '',
}: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate && !checked);
  }, [indeterminate, checked]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className={`checkbox ${className}`.trim()}
      checked={checked}
      disabled={disabled}
      aria-label={label}
      data-testid={testId}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}

interface FaviconProps {
  src?: string;
  size?: number;
  className?: string;
}

export function Favicon({ src, size = 20, className = '' }: FaviconProps) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (!src || failed) {
    return (
      <span
        className={`favicon favicon--fallback ${className}`.trim()}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <Globe size={Math.max(11, Math.round(size * 0.64))} strokeWidth={1.8} />
      </span>
    );
  }
  return (
    <img
      className={`favicon ${className}`.trim()}
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

export function Kbd({ children }: { children: string }) {
  return <kbd className="kbd">{children}</kbd>;
}
