import type { ProviderInteractionMode, RuntimeMode } from "@notcodex/contracts";
import { BotIcon, ListTodoIcon, PencilRulerIcon } from "lucide-react";
import { type ComponentProps, memo, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Separator } from "../ui/separator";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CompactComposerControlsMenu } from "./CompactComposerControlsMenu";
import { ProviderModelPicker } from "./ProviderModelPicker";
import {
  RuntimeModeMenuOption,
  runtimeModeConfig,
  runtimeModeOptions,
} from "./RuntimeModeMenuOption";

const ComposerModeControls = memo(function ComposerModeControls(props: {
  showInteractionModeToggle: boolean;
  interactionMode: ProviderInteractionMode;
  runtimeMode: RuntimeMode;
  showPlanToggle: boolean;
  planSidebarLabel: string;
  planSidebarOpen: boolean;
  onToggleInteractionMode: () => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  onTogglePlanSidebar: () => void;
}) {
  const runtimeModeOption = runtimeModeConfig[props.runtimeMode];
  const RuntimeModeIcon = runtimeModeOption.icon;
  const interactionModeTooltip =
    props.interactionMode === "plan"
      ? "Plan mode — click to return to normal build mode"
      : "Default mode — click to enter plan mode";
  const planSidebarTooltip = props.planSidebarOpen
    ? `Hide ${props.planSidebarLabel.toLowerCase()} sidebar`
    : `Show ${props.planSidebarLabel.toLowerCase()} sidebar`;

  const interactionModeToggle = props.showInteractionModeToggle ? (
    <>
      <Separator orientation="vertical" className="mx-0.5 hidden h-4 sm:block" />
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              className={cn(
                "shrink-0 whitespace-nowrap px-2 sm:px-3",
                props.interactionMode === "plan"
                  ? "bg-blue-500/10 text-blue-400 hover:bg-blue-500/15 hover:text-blue-300"
                  : "text-muted-foreground/70 hover:text-foreground/80",
              )}
              size="sm"
              type="button"
              onClick={props.onToggleInteractionMode}
              aria-label={interactionModeTooltip}
            />
          }
        >
          {props.interactionMode === "plan" ? (
            <PencilRulerIcon className="text-current opacity-100" />
          ) : (
            <BotIcon />
          )}
          <span className="sr-only sm:not-sr-only">
            {props.interactionMode === "plan" ? "Plan" : "Build"}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="top">{interactionModeTooltip}</TooltipPopup>
      </Tooltip>
    </>
  ) : null;

  return (
    <>
      <Separator orientation="vertical" className="mx-0.5 hidden h-4 sm:block" />

      <Tooltip>
        <Select
          value={props.runtimeMode}
          onValueChange={(value) => props.onRuntimeModeChange(value!)}
        >
          <TooltipTrigger
            render={
              <SelectTrigger
                variant="ghost"
                size="sm"
                className="font-medium"
                aria-label="Runtime mode"
              />
            }
          >
            <RuntimeModeIcon className="size-4" />
            <SelectValue>{runtimeModeOption.label}</SelectValue>
          </TooltipTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {runtimeModeOptions.map((mode) => {
              return (
                <SelectItem key={mode} value={mode} hideIndicator className="min-w-64 py-2">
                  <RuntimeModeMenuOption mode={mode} selected={props.runtimeMode === mode} />
                </SelectItem>
              );
            })}
          </SelectPopup>
        </Select>
        <TooltipPopup side="top">{runtimeModeOption.description}</TooltipPopup>
      </Tooltip>

      {interactionModeToggle}

      {props.showPlanToggle ? (
        <>
          <Separator orientation="vertical" className="mx-0.5 hidden h-4 sm:block" />
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  className={cn(
                    "shrink-0 whitespace-nowrap px-2 sm:px-3",
                    props.planSidebarOpen
                      ? "bg-blue-500/10 text-blue-400 hover:bg-blue-500/15 hover:text-blue-300"
                      : "text-muted-foreground/70 hover:text-foreground/80",
                  )}
                  size="sm"
                  type="button"
                  onClick={props.onTogglePlanSidebar}
                  aria-label={planSidebarTooltip}
                />
              }
            >
              <ListTodoIcon
                className={props.planSidebarOpen ? "text-current opacity-100" : undefined}
              />
              <span className="sr-only sm:not-sr-only">{props.planSidebarLabel}</span>
            </TooltipTrigger>
            <TooltipPopup side="top">{planSidebarTooltip}</TooltipPopup>
          </Tooltip>
        </>
      ) : null}
    </>
  );
});

/**
 * Model, effort, access and mode controls. They sit in the composer footer, or
 * in a quiet row below the message box.
 */
export function ComposerRunControls(props: {
  placement: "footer" | "below";
  compact: boolean;
  modelPicker: Omit<ComponentProps<typeof ProviderModelPicker>, "compact" | "triggerClassName">;
  modeControls: ComponentProps<typeof ComposerModeControls>;
  traitsPicker: ReactNode;
  traitsMenuContent: ReactNode;
}) {
  const { modeControls } = props;
  return (
    <div
      role="group"
      aria-label="Run settings"
      data-chat-composer-run-controls={props.placement}
      className={cn(
        "flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        props.placement === "footer"
          ? "-m-1 -ms-3.5 flex-1 p-1 ps-3.5"
          : "chat-composer-controls-row overflow-y-hidden px-1 pt-1.5 pb-1 [&_button]:h-6 [&_button]:min-h-6 [&_button]:text-xs [&_button]:font-normal pointer-coarse:[&_button]:h-9",
      )}
    >
      <ProviderModelPicker
        {...props.modelPicker}
        compact={props.compact}
        {...(props.placement === "footer" ? { triggerClassName: "-ms-2.5" } : {})}
      />
      {props.compact ? (
        <CompactComposerControlsMenu
          activePlan={modeControls.showPlanToggle}
          interactionMode={modeControls.interactionMode}
          planSidebarLabel={modeControls.planSidebarLabel}
          planSidebarOpen={modeControls.planSidebarOpen}
          runtimeMode={modeControls.runtimeMode}
          showInteractionModeToggle={modeControls.showInteractionModeToggle}
          traitsMenuContent={props.traitsMenuContent}
          onToggleInteractionMode={modeControls.onToggleInteractionMode}
          onTogglePlanSidebar={modeControls.onTogglePlanSidebar}
          onRuntimeModeChange={modeControls.onRuntimeModeChange}
        />
      ) : (
        <>
          {props.traitsPicker ? (
            <>
              <Separator orientation="vertical" className="mx-0.5 hidden h-4 sm:block" />
              {props.traitsPicker}
            </>
          ) : null}
          <ComposerModeControls {...modeControls} />
        </>
      )}
    </div>
  );
}
