import type { SVGProps } from "react";

import { NOT_CODEX_CORE_WORDMARK_PATH } from "./notCodexWordmarkPath";

export function NotCodexWordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="15.5309 37 94.3941 56.96" xmlns="http://www.w3.org/2000/svg">
      <path d={NOT_CODEX_CORE_WORDMARK_PATH} fill="currentColor" />
    </svg>
  );
}
