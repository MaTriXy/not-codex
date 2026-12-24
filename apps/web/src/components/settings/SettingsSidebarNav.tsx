import { useEffect, useRef, useState, useMemo, useCallback, type ComponentType } from "react";
import {
  ArchiveIcon,
  SearchIcon,
  XIcon,
  ArrowLeftIcon,
  BotIcon,
  WrenchIcon,
  BlocksIcon,
  FlaskConicalIcon,
  GitBranchIcon,
  KeyboardIcon,
  Link2Icon,
  PaletteIcon,
  Settings2Icon,
} from "lucide-react";
import { useCanGoBack, useNavigate } from "@tanstack/react-router";

import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
  useSidebar,
} from "../ui/sidebar";
import {
  NotCodexConnectSidebarAvatar,
  NotCodexConnectSidebarSignIn,
} from "../clerk/NotCodexConnectSidebarSignIn";

import { resolveEventKeys } from "../../keybindings";
import { Input } from "../ui/input";
import { Button } from "../ui/button";
import {
  searchSettings,
  SETTINGS_SECTION_LABELS,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";
import {
  useAvailableSettingsSearchItems,
  useNavigateToSetting,
} from "./useAvailableSettingsSearchItems";

export type SettingsSectionPath = SettingsPath;

const sectionIcons: Record<SettingsPath, ComponentType<{ className?: string }>> = {
  "/settings/general": Settings2Icon,
  "/settings/appearance": PaletteIcon,
  "/settings/keybindings": KeyboardIcon,
  "/settings/providers": BotIcon,
  "/settings/tools": WrenchIcon,
  "/settings/source-control": GitBranchIcon,
  "/settings/connections": Link2Icon,
  "/settings/integrations": BlocksIcon,
  "/settings/beta": FlaskConicalIcon,
  "/settings/archived": ArchiveIcon,
};
export const SETTINGS_NAV_ITEMS = (Object.keys(SETTINGS_SECTION_LABELS) as SettingsPath[]).map(
  (to) => ({
    to,
    label: SETTINGS_SECTION_LABELS[to],
    icon: sectionIcons[to],
  }),
);

export function SettingsSidebarNav({ pathname }: { pathname: string }) {
  const navigate = useNavigate();
  const canGoBack = useCanGoBack();
  const { isMobile, setOpenMobile, setOpen } = useSidebar();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const items = useAvailableSettingsSearchItems();
  const navigateToSetting = useNavigateToSetting();
  const results = useMemo(() => searchSettings(query, items), [query, items]);
  const activeIndex = Math.min(index, Math.max(0, results.length - 1));
  if (index !== activeIndex) setIndex(activeIndex);
  const active = results[activeIndex];
  const searching = query.trim().length > 0;
  const changeQuery = (value: string) => {
    setQuery(value);
    setIndex(0);
  };
  const selectResult = (item: SettingsSearchItem) => {
    if (isMobile) setOpenMobile(false);
    void navigateToSetting(item);
  };
  useEffect(() => {
    if (active)
      document.getElementById("settings-result-" + active.id)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey)
        return;
      const keys = resolveEventKeys(event);
      const find = (event.ctrlKey || event.metaKey) && !event.shiftKey && keys.has("f");
      const slash =
        !event.ctrlKey && !event.metaKey && keys.has("/") && (event.key === "/" || !event.shiftKey);
      // The Keybindings panel has its own Find and shortcut recorder.
      if ((!find && !slash) || (find && pathname === "/settings/keybindings")) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ((slash && (target.matches("input,textarea") || target.isContentEditable)) ||
          target.closest(
            '[role="dialog"]:not([data-slot="sidebar"]),[data-slot$="popup"],[data-keybinding-capture]',
          ))
      )
        return;
      event.preventDefault();
      if (!isMobile) setOpen(true);
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [isMobile, pathname, setOpen]);
  const handleSectionClick = useCallback(
    (to: SettingsSectionPath) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      void navigate({ to, hash: "", replace: true });
    },
    [isMobile, navigate, setOpenMobile],
  );
  const handleBackClick = useCallback(() => {
    if (isMobile) {
      setOpenMobile(false);
    }
    if (canGoBack) {
      window.history.back();
      return;
    }
    void navigate({ to: "/" });
  }, [canGoBack, isMobile, navigate, setOpenMobile]);

  return (
    <>
      <div
        className="relative mx-2 mt-3"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" && (query || event.repeat)) {
            event.preventDefault();
            event.stopPropagation();
            changeQuery("");
            input.current?.focus();
          }
        }}
      >
        <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={input}
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={searching && !!active}
          aria-controls={searching && active ? "settings-search-results" : undefined}
          aria-activedescendant={active ? "settings-result-" + active.id : undefined}
          aria-label="Search settings"
          placeholder="Search settings"
          value={query}
          className="h-8 px-8 text-[13px]"
          onChange={(event) => changeQuery(event.target.value)}
          onKeyDown={(event) => {
            if (!active || event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              setIndex(
                (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + results.length) %
                  results.length,
              );
            } else if (event.key === "Enter") {
              event.preventDefault();
              selectResult(active);
            }
          }}
        />
        {query && (
          <Button
            size="icon-xs"
            variant="ghost"
            className="absolute right-1 top-1/2 -translate-y-1/2"
            aria-label="Clear settings search"
            onClick={() => {
              changeQuery("");
              input.current?.focus();
            }}
          >
            <XIcon className="size-3.5" />
          </Button>
        )}
      </div>
      <SidebarContent className="overflow-x-hidden">
        <SidebarGroup className="px-2 py-3">
          {searching ? (
            active ? (
              <div
                role="listbox"
                id="settings-search-results"
                aria-label="Settings search results"
                className="flex flex-col gap-1"
              >
                {results.map((item, i) => (
                  <button
                    key={item.id}
                    type="button"
                    id={"settings-result-" + item.id}
                    role="option"
                    aria-selected={i === activeIndex}
                    tabIndex={-1}
                    className="flex w-full min-w-0 flex-col rounded-md px-2.5 py-1.5 text-left hover:bg-sidebar-accent aria-selected:bg-sidebar-accent aria-selected:text-sidebar-accent-foreground"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => selectResult(item)}
                  >
                    <span className="max-w-full truncate text-[13px] font-medium">
                      {item.title}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {SETTINGS_SECTION_LABELS[item.to]}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p role="status" className="px-2 text-xs text-muted-foreground">
                No settings found
              </p>
            )
          ) : (
            <SidebarMenu>
              {SETTINGS_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = pathname === item.to;
                return (
                  <SidebarMenuItem key={item.to}>
                    <SidebarMenuButton
                      size="sm"
                      isActive={isActive}
                      className={
                        isActive
                          ? "gap-2.5 px-2.5 py-2 text-left text-[13px] font-medium text-foreground"
                          : "gap-2.5 px-2.5 py-2 text-left text-[13px] text-muted-foreground/70 hover:text-foreground/80"
                      }
                      onClick={() => handleSectionClick(item.to)}
                    >
                      <Icon
                        className={
                          isActive
                            ? "size-4 shrink-0 text-foreground"
                            : "size-4 shrink-0 text-muted-foreground/60"
                        }
                      />
                      <span className="truncate">{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          )}
        </SidebarGroup>
      </SidebarContent>

      <SidebarSeparator />
      <SidebarFooter className="p-2">
        <NotCodexConnectSidebarSignIn />
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1">
          <SidebarMenu className="min-w-0">
            <SidebarMenuItem>
              <SidebarMenuButton
                size="sm"
                className="gap-2 px-2 py-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={handleBackClick}
              >
                <ArrowLeftIcon className="size-4" />
                <span>Back</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          <NotCodexConnectSidebarAvatar />
        </div>
      </SidebarFooter>
    </>
  );
}
