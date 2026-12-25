import { DialogButton, Focusable, GamepadButton, TextField } from "@decky/ui";
import { useState, type CSSProperties, type ReactNode } from "react";
import { FaCog, FaSearch, FaTimes } from "react-icons/fa";
import { tr } from "../i18n";
import {
  actionBackgrounds,
  actionBorders,
  actionColors,
  smartPathParts,
  type ActionTone,
} from "../utils";

export const textStyle: CSSProperties = {
  fontSize: "12.5px",
  lineHeight: "1.2",
  fontWeight: 650,
  width: "100%",
  display: "block",
};

export const sectionText: CSSProperties = {
  fontSize: "13.5px",
  lineHeight: "1.2",
  fontWeight: 700,
  width: "100%",
  textAlign: "left",
};

export function PathWithBoldFilename({ path, userHome }: { path: string; userHome?: string }) {
  const { badge, dir, file } = smartPathParts(path, userHome);
  return (
    <span style={{ display: "inline-flex", alignItems: "baseline", gap: "5px", maxWidth: "100%" }}>
      <span
        aria-hidden="true"
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          minWidth: "25px",
          height: "13px",
          padding: "0 3px",
          borderRadius: "3px",
          boxSizing: "border-box",
          fontSize: "7.5px",
          lineHeight: "13px",
          fontWeight: 800,
          letterSpacing: ".15px",
          color: "rgba(255,255,255,.82)",
          background: "rgba(255,255,255,.10)",
          border: "1px solid rgba(255,255,255,.16)",
          flex: "0 0 auto",
        }}
      >
        {badge}
      </span>
      <span style={{ minWidth: 0, wordBreak: "break-all" }}>
        {dir}
        <strong style={{ fontWeight: 800, color: "rgba(255,255,255,.82)" }}>{file}</strong>
      </span>
    </span>
  );
}

export function ActionButton({
  children,
  onClick,
  disabled = false,
  tone = "neutral",
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: ActionTone;
}) {
  const [focused, setFocused] = useState(false);
  const normalText = tone === "neutral" ? "rgba(255,255,255,.92)" : actionColors[tone];
  return (
    <Focusable
      noFocusRing
      onGamepadFocus={() => setFocused(true)}
      onGamepadBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{ width: "100%", minWidth: 0 }}
    >
      <DialogButton
        onClick={onClick}
        disabled={disabled}
        style={{
          width: "100%",
          minWidth: 0,
          minHeight: "34px",
          height: "34px",
          margin: "3px 0",
          padding: "2px 10px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "7px",
          fontSize: "12.5px",
          fontWeight: 700,
          borderLeft: disabled ? undefined : `3px solid ${actionColors[tone]}`,
        }}
      >
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            color: disabled ? undefined : focused ? "#111" : normalText,
            fontWeight: 800,
            textShadow: focused ? "none" : tone === "neutral" ? undefined : "0 1px 2px rgba(0,0,0,.55)",
            transition: "color .08s ease",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            maxWidth: "100%",
          }}
        >
          {children}
        </span>
      </DialogButton>
    </Focusable>
  );
}

export function CompactIconButton({
  label,
  onClick,
  disabled = false,
  tone = "danger",
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  tone?: ActionTone;
  children: ReactNode;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <Focusable
      noFocusRing
      onGamepadFocus={() => setFocused(true)}
      onGamepadBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{ width: "34px", minWidth: "34px", height: "32px", flex: "0 0 34px" }}
    >
      <DialogButton
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        style={{
          width: "34px",
          minWidth: "34px",
          height: "32px",
          minHeight: "32px",
          padding: 0,
          margin: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "6px",
          boxSizing: "border-box",
          color: disabled ? undefined : "#fff",
          background: disabled ? undefined : focused ? "rgba(255,255,255,.18)" : actionBackgrounds[tone],
          border: `${focused ? 2 : 1}px solid ${disabled ? "transparent" : focused ? "#fff" : actionBorders[tone]}`,
          boxShadow: focused ? "0 0 0 1px rgba(255,255,255,.22), 0 0 10px rgba(255,255,255,.18)" : "none",
        }}
      >
        {children}
      </DialogButton>
    </Focusable>
  );
}

export function SettingsIconButton({
  label,
  onClick,
  disabled = false,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <Focusable
      noFocusRing
      onGamepadFocus={() => setFocused(true)}
      onGamepadBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{ width: "26px", minWidth: "26px", height: "26px", flex: "0 0 26px" }}
    >
      <DialogButton
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        style={{
          width: "26px",
          minWidth: "26px",
          height: "26px",
          minHeight: "26px",
          padding: 0,
          margin: 0,
          borderRadius: "5px",
          boxSizing: "border-box",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "11px",
          color: disabled ? undefined : "#fff",
          background: focused ? "rgba(255,255,255,.18)" : "rgba(255,255,255,.055)",
          border: `${focused ? 2 : 1}px solid ${focused ? "#fff" : "rgba(255,255,255,.10)"}`,
          boxShadow: focused ? "0 0 0 1px rgba(255,255,255,.22), 0 0 10px rgba(255,255,255,.18)" : "none",
        }}
      >
        <FaCog />
      </DialogButton>
    </Focusable>
  );
}

export function ModalActionButton({
  children,
  onClick,
  disabled = false,
  tone = "neutral",
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: ActionTone;
}) {
  return (
    <DialogButton
      disabled={disabled}
      onClick={onClick}
      style={{
        flex: "1 1 0",
        minWidth: 0,
        height: "42px",
        margin: 0,
        padding: "0 12px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: "12.5px",
        fontWeight: 700,
        color: disabled ? undefined : "#fff",
        background: disabled ? undefined : actionBackgrounds[tone],
        border: `1px solid ${disabled ? "transparent" : actionBorders[tone]}`,
        borderRadius: "7px",
      }}
    >
      {children}
    </DialogButton>
  );
}

export function SectionToggle({
  open,
  label,
  count,
  onClick,
  tone = "neutral",
}: {
  open: boolean;
  label: string;
  count?: number;
  onClick: () => void;
  tone?: ActionTone;
}) {
  return (
    <DialogButton
      onClick={onClick}
      style={{
        width: "100%",
        minWidth: 0,
        minHeight: "34px",
        height: "34px",
        margin: "4px 0",
        padding: "2px 10px",
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-start",
        borderRadius: "7px",
        textAlign: "left",
        borderLeft: `3px solid ${actionColors[tone]}`,
      }}
    >
      <span style={sectionText}>
        {open ? "▾" : "▸"} {label}
        {count != null ? ` (${count})` : ""}
      </span>
    </DialogButton>
  );
}

export type NavOrientation = "horizontal" | "vertical";

export function DirectionalNavZone({
  orientation,
  children,
  lockCross = false,
  className,
  style,
}: {
  orientation: NavOrientation;
  children: ReactNode;
  lockCross?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const flow = orientation === "horizontal" ? "right" : "down";
  return (
    <Focusable
      className={className}
      flow-children={flow}
      style={style}
      onGamepadDirection={
        lockCross
          ? (evt) => {
              const button = evt.detail?.button;
              const cross =
                orientation === "horizontal"
                  ? button === GamepadButton.DIR_UP || button === GamepadButton.DIR_DOWN
                  : button === GamepadButton.DIR_LEFT || button === GamepadButton.DIR_RIGHT;
              if (cross) {
                evt.preventDefault();
                evt.stopPropagation();
              }
            }
          : undefined
      }
    >
      {children}
    </Focusable>
  );
}

export function QuickSearchInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
}) {
  return (
    <DirectionalNavZone
      orientation="horizontal"
      style={{
        display: "flex",
        alignItems: "center",
        gap: "6px",
        marginTop: "6px",
        padding: "0 2px",
        width: "100%",
        boxSizing: "border-box",
      }}
    >
      <FaSearch style={{ fontSize: "11px", opacity: 0.55, flex: "0 0 auto" }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <TextField
          value={value}
          placeholder={placeholder ?? tr("searchPlaceholder")}
          onChange={(e) => onChange(e?.target?.value ?? "")}
        />
      </div>
      {value && (
        <CompactIconButton label={tr("clearSelection")} tone="neutral" onClick={() => onChange("")}>
          <FaTimes />
        </CompactIconButton>
      )}
    </DirectionalNavZone>
  );
}

