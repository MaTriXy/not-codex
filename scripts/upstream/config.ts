/**
 * The tables behind the T3 Code import. `rename.ts` applies them and `check.ts` verifies the
 * result. Add a rule here instead of editing a file on `vendor/t3code` by hand.
 */

export const UPSTREAM_REPOSITORY = "https://github.com/pingdotgg/t3code.git";
export const VENDOR_BRANCH = "vendor/t3code";
export const PIN_TRAILER = "Upstream-Pin";
/** Written by `import.ts` on `vendor/t3code`, so a merge brings the right record with it. */
export const PIN_FILE = "docs/upstream/pin.json";
export const ARTWORK_FILE = "docs/upstream/artwork.json";

/**
 * Upstream paths that never enter `vendor/t3code`. Each is a T3 service, a T3 brand asset, or a
 * file that Not Codex replaces as a whole. Dropping them here means that upstream changes to them
 * cannot conflict with ours.
 */
export const DROPPED_PATHS: readonly RegExp[] = [
  // Vendored copies of other projects. `vp run sync:repos` can clone them locally.
  /^\.repos\//,
  // T3's workflows, bots, vouch lists, triage playbook and README pictures. `check:changed` and its
  // test import the CI change map, so those two files stay.
  /^\.github\/(?!scripts\/ci-changes\.(?:cjs|d\.cts)$)/,
  /^\.agents\/skills\/(?:contribution-triage|launch-video)\//,
  // The command that starts T3's issue triage. The layer also switches off its button.
  /^apps\/server\/src\/cli\/triage(?:\.test)?\.ts$/,
  /^apps\/server\/src\/triage\/triagePrompt\.test\.ts$/,
  // Account page that sells more tunnels through T3 Chat, another product.
  /^apps\/web\/src\/components\/clerk\/(?:T3ChatUserProfilePage\.tsx|useT3ChatLink\.ts)$/,
  // Notes for T3's Cursor Cloud machines. They name an old Node and the live data folder.
  /^\.cursor\/rules\/cursor-cloud\.mdc$/,
  // T3's status page, state key and package repositories.
  /^infra\/(?:state-key|status)\//,
  /^packaging\//,
  /^scripts\/(?:aur-release\.test|notify-discord-release|notify-discord-release\.test)\.ts$/,
  // Documents and sites that state T3's identity, terms or policies.
  /^(?:README|AGENTS|CONTRIBUTING|SECURITY|TRADEMARK)\.md$/,
  // Settings of T3's review bots, and the file that switches T3 Connect on in source builds.
  /^\.coderabbit\.config\.ts$/,
  /^\.macroscope\//,
  /^\.env\.example$/,
  /^apps\/(?:docs|marketing)\//,
  // T3 logos and icons. Ours sit at the renamed paths.
  /^assets\//,
  /^apps\/web\/public\/(?:apple-touch-icon|favicon|icon-)[^/]*$/,
  /^apps\/mobile\/assets\/android-(?:icon-(?:foreground|mark|background-\w+)|notification-icon)\.png$/,
  /^apps\/mobile\/assets\/(?:splash\/welcome-(?:dark|light)\.png|welcome\.jpg)$/,
  /^apps\/mobile\/assets\/welcome-motion\/(?:light\/)?mark\.png$/,
  /^apps\/mobile-nitro\/android\/app\/src\/main\/res\/drawable-nodpi\/ic_launcher_foreground\.png$/,
  // Screenshots that show the T3 logo.
  /^docs\/user\/images\/[^/]+\.webp$/,
];

/** The dropped files that are drawings of the T3 brand. */
export const ARTWORK_PATHS: readonly RegExp[] = [
  /^assets\/.*\.(?:png|ico|icns|svg|car|jpg|webp)$/,
  /^apps\/marketing\/public\/[^/]*\.(?:png|ico|svg)$/,
  /^apps\/web\/public\/(?:apple-touch-icon|favicon|icon-)[^/]*$/,
  /^apps\/mobile\/assets\/(?:android-(?:icon-(?:foreground|mark|background-\w+)|notification-icon)|splash\/welcome-(?:dark|light)|welcome-motion\/(?:light\/)?mark)\.png$/,
  /^apps\/mobile\/assets\/welcome\.jpg$/,
  /^apps\/mobile-nitro\/android\/app\/src\/main\/res\/drawable-nodpi\/ic_launcher_foreground\.png$/,
  /^docs\/user\/images\/[^/]+\.webp$/,
];

/** Files copied byte for byte: licenses, patches to other packages, and fork tarballs. */
export const VERBATIM_FILES: readonly RegExp[] = [
  /^LICENSE$/,
  /^patches\//,
  /^third-party-licenses\//,
  /^apps\/[^/]+\/deps\//,
  /\/Vendor\//,
];

/** One approved use of an old name. `check.ts` accepts these and nothing else. */
export interface KeptName {
  readonly pattern: RegExp;
  readonly reason: string;
}

export const KEPT_NAMES: readonly KeptName[] = [
  {
    pattern: /(?<![\w-])t3\.json/,
    reason: "Project settings file that users already have in their repositories.",
  },
  {
    // The second look-behind accepts an escaped line break in front of the name.
    pattern: /(?:(?<![A-Za-z0-9])|(?<=\\n))T3\.[a-z]\w*/,
    reason: "Global that workflow definition files call. A new name would break existing files.",
  },
  {
    pattern: /(?<![A-Za-z0-9])T3\.(?:Tick|WebhookRequest)\b/,
    reason: "Types of the workflow global.",
  },
  {
    // Not the tool part of mcp__t3-code__t3_thread_read.
    pattern: /(?<![A-Za-z0-9])(?<!mcp)__t3\w+/,
    reason: "Hidden globals of the workflow runner and its fixtures.",
  },
  {
    pattern: /T3[ _-]?Chat\w*|t3\.chat\b|\w*T3Chat\w*|T3CHAT_\w*|t3chat[\w-]*/,
    reason: "T3 Chat is another product. The relay can link an account of it.",
  },
  { pattern: /-with-t3-chat\b/, reason: "Link to a heading that names T3 Chat." },
  {
    pattern: /\bt3dotgg\b/,
    reason: "GitHub account of a person, in links and in the source of evals.",
  },
  { pattern: /t3\.gg\b/, reason: "Address of a third party in test data." },
  {
    pattern: /T3SplitDisplayModeChanged|\bic_t3_\w+/,
    reason: "Native names that a file in patches/ also uses.",
  },
  {
    pattern: /[\w.-]*-t3\.\d[\w.-]*/,
    reason: "Version numbers of published fork tarballs.",
  },
  { pattern: /`T3`/, reason: "The workflow global, in documents and in the skill for agents." },
  { pattern: /\bt3_write_pty\b/, reason: "Import name inside ghostty-write-pty.wasm." },
  { pattern: /(?<![\w-])t3\.(?:micro|small|medium|large)\b/, reason: "AWS instance sizes." },
  {
    pattern: /\bt3CodeRange\b/,
    reason: "Model manifest field. Its values are T3 Code version ranges.",
  },
  {
    pattern: /Copyright \(c\) \d+ T3 Tools,? Inc\.?/,
    reason: "MIT copyright line.",
  },
];

/** Files whose old names are sample input for a spelling or search algorithm: only their imports change. */
export const SAMPLE_TEXT_FILES: readonly RegExp[] = [
  /speech\/(?:customWords|SpeechService)\.test\.ts$/,
  /^packages\/shared\/src\/speech\.test\.ts$/,
  /^packages\/client-runtime\/src\/state\/filesystem\.test\.ts$/,
];

const T3_GLYPH =
  "M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509ZM86.7253 93.96C82.832 93.96 78.9653 93.4533 75.1253 92.44C71.2853 91.3733 68.032 89.88 65.3653 87.96L70.4053 78.04C72.5386 79.5867 75.0186 80.8133 77.8453 81.72C80.672 82.6267 83.5253 83.08 86.4053 83.08C89.6586 83.08 92.2186 82.44 94.0853 81.16C95.952 79.88 96.8853 78.12 96.8853 75.88C96.8853 73.7467 96.0586 72.0667 94.4053 70.84C92.752 69.6133 90.0853 69 86.4053 69H80.4853V60.44L96.0853 42.76L97.5253 47.4H68.1653V37H107.365V45.4L91.8453 63.08L85.2853 59.32H89.0453C95.9253 59.32 101.125 60.8667 104.645 63.96C108.165 67.0533 109.925 71.0267 109.925 75.88C109.925 79.0267 109.099 81.9867 107.445 84.76C105.792 87.48 103.259 89.6933 99.8453 91.4C96.432 93.1067 92.0586 93.96 86.7253 93.96Z";
/** A clean outline of our own mark (apps/mobile/assets/widget/NotCodexMark.png), in T3's view box. */
const NOT_CODEX_GLYPH =
  "M44.35 37H71.7A4.5 4.5 0 0 1 76.2 41.5V44.6A1 1 0 0 1 75.2 45.6H61.9A4.2 4.2 0 0 0 57.7 49.8V61.15A1 1 0 0 1 56.7 62.15H41.85A2 2 0 0 1 39.85 60.15V41.5A4.5 4.5 0 0 1 44.35 37ZM63.25 47.05H76.7A0.9 0.9 0 0 0 77.6 46.15A0.7 0.7 0 0 1 78.3 45.45H83.15A4 4 0 0 1 87.15 49.45V82.45A6 6 0 0 1 81.15 88.45H70.8A1 1 0 0 1 69.8 87.45V75.05A3.2 3.2 0 0 0 66.6 71.85H62.05A2.8 2.8 0 0 1 59.25 69.05V51.05A4 4 0 0 1 63.25 47.05ZM42.1 63.7H57.6V69.5A4 4 0 0 0 61.6 73.5H64.6A3.75 3.75 0 0 1 68.35 77.25V89.96A4 4 0 0 1 64.35 93.96H42.1A4 4 0 0 1 38.1 89.96V67.7A4 4 0 0 1 42.1 63.7ZM45.85 75.6V77.7L50.1 80.5L45.85 83.3V85.6L53.3 80.9V80.1ZM53.4 84.87V86.75H61.05V84.87Z";

/** Android drawings write a comma inside each pair of coordinates. */
const asAndroidPath = (path: string) => path.replace(/(-?[\d.]+) (-?[\d.]+)/g, "$1,$2");

const T3_ANDROID_CERTIFICATES = [
  "B9:F5:1E:D5:A7:6C:D1:86:C9:51:08:F2:19:91:B7:D5:3A:58:FD:A9:83:12:A9:E3:53:E2:1A:59:B2:42:03:B6",
  "BE:B8:BD:67:53:2F:12:95:0A:30:62:88:91:C1:2F:D0:CF:20:28:C3:81:5D:6D:31:45:E7:5A:AF:24:A2:8F:18",
  "9D:3A:23:5D:29:CE:45:D0:02:42:CB:53:AF:B0:61:6D:B9:8C:A1:E6:5F:2E:7B:46:21:63:A0:9C:9B:0A:68:AC",
] as const;
const placeholderCertificate = (last: string) => `${"00:".repeat(31)}${last}`;

/** T3's keys, account ids and drawings, which no name rule can see. Placeholders are invalid on purpose. */
export const OPAQUE_IDENTITIES: readonly (readonly [from: string, to: string])[] = [
  ["pk_live_Y2xlcmsudDMuY29kZXMk", "pk_live_Y2xlcmsubm90Y29kZXguYnByby5kZXYk"], // Clerk: clerk.notcodex.bpro.dev
  ["hzxSgY2cH10sDU2r", "not-configured"], // Clerk OAuth client
  ["d763fcb8-d37c-41ea-a773-b54a0ab4a454", "00000000-0000-4000-8000-000000000000"], // Expo project
  ["ARK85ZXQ4Z", "XXXXXXXXXX"], // Apple team
  ["6787819824", "0000000000"], // App Store app
  // Android signing certificates. The React Native debug certificate is public, so it stays.
  [T3_ANDROID_CERTIFICATES[0], placeholderCertificate("01")],
  [T3_ANDROID_CERTIFICATES[1], placeholderCertificate("02")],
  [T3_ANDROID_CERTIFICATES[2], placeholderCertificate("03")],
  [
    "https://t3-task-cache.pinglabs.workers.dev/projects/t3code",
    "https://task-cache.invalid/projects/not-codex",
  ],
  ["https://discord.gg/jn4EGJjrvv", "https://github.com/matrixy/not-codex/issues"], // T3's community
  [T3_GLYPH, NOT_CODEX_GLYPH],
  [asAndroidPath(T3_GLYPH), NOT_CODEX_GLYPH],
];

export interface NameRule {
  readonly from: string | RegExp;
  readonly to: string;
  /** Restricts the rule to files whose path matches. */
  readonly files?: RegExp;
}
const rule = (from: string | RegExp, to: string, files?: RegExp): NameRule =>
  files ? { from, to, files } : { from, to };

/** Rules that are safe in minified and generated text too. Most specific first. */
export const EXACT_NAME_RULES: readonly NameRule[] = [
  rule("pingdotgg/t3code", "matrixy/not-codex"),
  rule("pingdotgg%2Ft3code", "matrixy%2Fnot-codex"),
  rule(/\bt3code(?=#\d)/g, "not-codex"),
  rule('repo: "t3code"', 'repo: "not-codex"'),
  // The same repository, as test data of these files. "t3code/pr-<n>" is a branch of the app.
  rule("t3code perf audit", "notcodex perf audit"),
  rule("t3coed", "notcoedx"),
  rule(
    /t3code(?!\/pr-)/g,
    "not-codex",
    /(?:operations\/projects|readAloud|BitbucketApi|githubUpdateFeed)\.test\.ts$/,
  ),
  rule("pingdotgg/homebrew-t3code", "matrixy/homebrew-not-codex"),
  rule("Pingdotgg/T3code", "Matrixy/Not-codex"),
  rule("PingDotGG/T3Code", "MaTriXy/Not-Codex"),
  // Real repositories of the T3 team that the code downloads from or tests against stay.
  rule(
    /pingdotgg(?!\/(?:audio\.cpp|uploadthing|libs|react-native-screens|pierre|enriched-markdown)\b)/g,
    "matrixy",
  ),
  // One domain for all hosts, so that code and tests that relate them still agree. Only our site
  // exists there today. T3's own services map to names that do not resolve, and the layer turns
  // them off. The optional backslash covers regular expressions.
  rule(/\bt3(\\?)\.(?:codes|tools)\b/g, "notcodex$1.bpro$1.dev"),
  rule(/\bT3\.CODES\b/g, "NOTCODEX.BPRO.DEV"),
  rule("hello@t3tools.com", "support@notcodex.bpro.dev"),
  rule("t3dotcodes", "notcodex"),
  // notcodex.com and notcodex.sh are not ours.
  rule("https://t3tools.com", "https://notcodex.bpro.dev"),
  rule(/\bt3\.sh\b/g, "example.com", /\/showcaseEnvironmentRows\.ts$/),
  // The agent-facing MCP server is "not-codex" and its tools are "notcodex_*". The separator keeps a
  // server prefix apart from a tool prefix, as in upstream's "t3-code" and "t3_*".
  // OpenCode names a tool "<server>_<tool>" and models reject more than 64 characters. Our names are
  // longer than T3's, so the hash in the server name is shorter. IDENTITY_EDITS change the code.
  rule(/(?<![A-Za-z0-9])t3-code-([0-9a-f]{12})[0-9a-f]{4}(?![0-9a-z])/g, "not-codex-$1"),
  rule(/(?<![A-Za-z0-9])t3-code(?![A-Za-z0-9])/g, "not-codex"),
  rule(/(?<=(?:^|[^A-Za-z0-9_]|mcp__))t3_code(?![A-Za-z0-9])/g, "not_codex"),
  rule(/t3\[([-_ ]+)\]\??code/g, "not[$1]codex"),
  // The palette named after T3 Chat. Its new id must differ from the stock theme, "t3-code".
  rule(/T3_CHAT_(?=THEME|DARK)/g, "PLUM_"),
  rule(/(?<!AccountPage\(")t3-chat/g, "plum", /^(?!.*(?:clerk|cloud|relay))/),
  // Environment variables.
  rule(/\bt3code_home\b/g, "not_codex_home"),
  rule(/\bt3_(?=boot_service_unit|service_launcher_context)/g, "not_codex_core_"),
  rule(/\^T3\(\?:CODE\)\?_/g, "^NOT_CODEX_"),
  rule("T3CODE_", "NOT_CODEX_"),
  rule("T3_CODE_", "NOT_CODEX_APP_"),
  rule("T3Code_", "Not_Codex_"),
  rule(/\bt3_(?=[A-Z])/g, "not_codex_core_"),
  // An AppImage mounts at ".mount_", the first six letters of its file name and a random part.
  rule(/(?<=\.mount_)T3-Cod/g, "Not-Co"),
  rule(/(?<=\.mount_)T3-(?=\[)/g, "Not-Co"),
  // Names that touch a space, a tag or an escape where the general rules would go wrong.
  rule(/(?<=-Namespace )T3\b|(?<=\[)T3(?=\.Env\])/g, "NotCodex"),
  rule(/<(strong|b)>T3<\/\1> Code/g, "<$1>Not Codex</$1>"),
  rule(/T3(%20|\+)Code/g, "Not$1Codex"),
  rule(/(?<=%3A)t3(?=%3A)/g, "notcodex"),
  rule(/T3(?='"'"'s)/g, "Not Codex"),
  rule(/(?<=\\n)t3(?=[A-Z][a-z])/g, "notCodex"),
  rule(/(?<=\\n|\\b|%s|\[1m)t3(?![0-9A-Za-z])/g, "notcodex"),
  // Product and package names.
  rule("T3-code", "Not-codex"),
  rule("T3 Code", "Not Codex"),
  rule("T3Code", "NotCodex"),
  rule("T3-Code", "Not-Codex"),
  rule(/T3 Tools,? Inc\.?/g, "Not Codex"),
  rule("T3 Tools", "Not Codex"),
  rule("T3Tools", "NotCodex"),
  rule("T3CODE", "NOTCODEX"),
  rule("t3tools", "notcodex"),
  rule("t3Tools", "notCodex"),
  rule("T3TOOLS", "NOTCODEX"),
  rule("T3code", "Notcodex"),
  rule("t3Code", "notCodexApp"),
  rule("t3code", "notcodex"),
];

/** Rules for "T3" and "t3" alone. They need readable source, so they skip minified lines. */
export const SHORT_NAME_RULES: readonly NameRule[] = [
  rule(/\bX-T3-/g, "X-NotCodex-"),
  // One prefix for all of them, so that no two variables can meet.
  rule(/(?<![A-Z0-9])T3_(?=[A-Z])/g, "NOT_CODEX_CORE_"),
  rule(/(?<![A-Z0-9])T3-(?=[A-Za-z])/g, "Not-Codex-"),
  // Prose such as "T3 Connect", but not a type parameter named T3.
  rule(
    /(?<![A-Z0-9])(?<!\b(?:type|interface|class|const|let|import|typeof) )T3(?=[ -][A-Za-zÀ-\uFFFF])(?! (?:extends|implements|as|satisfies)\b)/g,
    "Not Codex",
  ),
  rule(/(?<![A-Z0-9])T3(?=['’]s\b)/g, "Not Codex"),
  rule(/(?<![A-Z0-9])T3(?=[A-Z][a-z]|[A-Z]{2,})/g, "NotCodex"),
  rule(/(?<=[a-z])T3(?![0-9a-z])/g, "NotCodex"),
  rule(/(?<=["'`>])T3(?=["'`<])/g, "Not Codex"),
  rule(
    /(?<=[a-z][’']?s? )(?<!\b(?:type|interface|class|const|let|import|typeof) )T3(?=[.,?!;:)]?(?:\s|$|["'`]))/g,
    "Not Codex",
  ),
  rule(/(?<![A-Za-z0-9_$])T3(?![A-Za-z0-9_])/g, "Not Codex", /\/translations\/[^/]+\.json$/),
  rule(/(?<![A-Za-z0-9])t3(?=[A-Z][a-z])/g, "notCodex"),
  rule(/(?<![A-Za-z0-9])t3(?=[a-z]{3})/g, "notcodex"),
  rule(/(?<=app-)t3(?=[a-z])/g, "notcodex"),
  rule(/(?<![A-Za-z0-9])t3_(?=[a-z{*$])/g, "notcodex_"),
  // The command, ~/.t3, @t3 and font-t3-*. An escaped tab in front of a "3" is not a name.
  rule(/(?<![A-Za-z0-9])(?!(?<=[^\\]\\)t3\\t)t3(?![A-Za-z0-9])/g, "notcodex"),
];

const T3_BANNER_SH = `  printf '  %s\\n' '██████████ ████████ ' >&2
  printf '  %s\\n' '    ███       ▄██▀       Not Codex' >&2
  printf '  %s%s     %sCLI installer%s\\n' '    ███       ████▄ ' "$reset" "$muted" "$reset$bold" >&2
  printf '  %s\\n' '    ███    ▄     ███' >&2
  printf '  %s\\n' '    ███    ███████▀ ' >&2
`;
const NOT_CODEX_BANNER_SH = `  printf '  %s\\n' '██▄       ' >&2
  printf '  %s\\n' '  ▀█▄          Not Codex' >&2
  printf '  %s%s     %sCLI installer%s\\n' '  ▄█▀     ' "$reset" "$muted" "$reset$bold" >&2
  printf '  %s\\n' '██▀  █████' >&2
`;
const T3_BANNER_PS1 = `    "########## ######## ",
    "    ###       _##^  ",
    "    ###       ####_ ",
    "    ###    _     ###",
    "    ###    #######^ "
`;
const NOT_CODEX_BANNER_PS1 = `    "##_       ",
    "  ^#_     ",
    "  _#^     ",
    "##^  #####"
`;

/** Exact edits that a name rule cannot make. A count that does not match stops the import, so a redesign is noticed. */
export const IDENTITY_EDITS: readonly {
  readonly file: string;
  readonly count: number;
  readonly from: string;
  readonly to: string;
}[] = [
  {
    file: "apps/web/src/components/sidebar/SidebarChrome.tsx",
    count: 1,
    from: `{/* oxlint-disable-next-line notcodex/no-untranslated-copy -- product wordmark */}
        {"Code"}`,
    to: '{"Not Codex"}',
  },
  {
    // Our square mark cannot be read at the height of one capital letter.
    file: "apps/web/src/components/sidebar/SidebarChrome.tsx",
    count: 1,
    from: '<NotCodexWordmark aria-label="Not Codex" className="h-[1cap] w-auto shrink-0" />',
    to: '<NotCodexWordmark aria-hidden className="h-4 w-auto shrink-0 self-center" />',
  },
  {
    file: "apps/web/src/components/ui/standalone-page.tsx",
    count: 1,
    from: `{/* oxlint-disable-next-line notcodex/no-untranslated-copy -- product wordmark */}
          <span className="text-lg font-medium tracking-tight">Code<`,
    to: '<span className="text-lg font-medium tracking-tight">Not Codex<',
  },
  // Upstream draws its logo and then the word "Code". Our name needs both words.
  {
    file: "apps/mobile/src/components/CompactBrandTitle.tsx",
    count: 1,
    from: 'WORDMARK_SUFFIX = "Code"',
    to: 'WORDMARK_SUFFIX = "Not Codex"',
  },
  {
    file: "apps/mobile-nitro/Modules/NotCodexUIKit/ios/HybridNavigationBarItems.swift",
    count: 2,
    from: '"Code"',
    to: '"Not Codex"',
  },
  {
    file: "apps/mobile-nitro/Modules/NotCodexUIKit/android/src/main/java/com/margelo/nitro/app/notcodexuikit/HybridNavigationBarItems.kt",
    count: 1,
    from: 'text = "Code"',
    to: 'text = "Not Codex"',
  },
  {
    file: "apps/web/src/components/wrapped/shareCard.ts",
    count: 1,
    from: 'text(codeX, nameBase, "Code"',
    to: 'text(codeX, nameBase, "Not Codex"',
  },
  // No hosted app of ours exists.
  {
    file: "docs/user/images/how-it-works.svg",
    count: 1,
    from: "app.notcodex.bpro.dev or local",
    to: "In your browser",
  },
  {
    file: "apps/server/src/policy/policyTemplates.ts",
    count: 1,
    from: "Remote: phones, other computers, app.notcodex.bpro.dev",
    to: "Remote: phones and other computers",
  },
  {
    // That skill is a dropped path.
    file: ".agents/skills/record-feature-clip/SKILL.md",
    count: 1,
    from: "; use launch-video for a polished announcement video",
    to: "",
  },
  // The installers print the T3 logo in block characters. Ours print a command prompt.
  {
    file: "scripts/install.sh",
    count: 1,
    from: T3_BANNER_SH,
    to: NOT_CODEX_BANNER_SH,
  },
  {
    file: "scripts/install.ps1",
    count: 1,
    from: T3_BANNER_PS1,
    to: NOT_CODEX_BANNER_PS1,
  },
  {
    // One line, so that the lint comment above it still applies.
    file: "apps/mobile/src/widgets/SubscriptionUsage.android.tsx",
    count: 2,
    from: '"Open Not Codex to connect"',
    to: '"Open app to connect"',
  },
  {
    file: "packages/shared/src/themePalettes.ts",
    count: 1,
    from: 'label: "T3 Chat"',
    to: 'label: "Plum"',
  },
  {
    // Two letters fewer, because our folder name is two letters longer.
    file: "packages/shared/src/desktopAppControl.test.ts",
    count: 2,
    from: '"x".repeat(56)',
    to: '"x".repeat(54)',
  },
  {
    // The code comes from a hash of our own label.
    file: "packages/shared/src/hostRequest.test.ts",
    count: 1,
    from: '"CYPP-M4EE"',
    to: '"8494-RB8B"',
  },
  // The test needs a known value of two letters, too short to remove.
  {
    file: "packages/shared/src/telemetryScrub.test.ts",
    count: 2,
    from: "failed for notcodex and",
    to: "failed for nc and",
  },
  {
    file: "packages/shared/src/telemetryScrub.test.ts",
    count: 1,
    from: '["notcodex", "Bob", "x"]',
    to: '["nc", "Bob", "x"]',
  },
  // The shorter hash of the OpenCode server name. See the rule for "t3-code-<hash>" above.
  {
    file: "packages/provider-opencode/src/server/v2/adapter.ts",
    count: 1,
    from: "return `not-codex-${Hex.encode(digest).slice(0, 16)}`",
    to: "return `not-codex-${Hex.encode(digest).slice(0, 12)}`",
  },
  {
    file: "apps/server/src/orchestration-v2/Adapters/OpenCode2Adapter.test.ts",
    count: 1,
    from: "/^not-codex-[0-9a-f]{16}$/",
    to: "/^not-codex-[0-9a-f]{12}$/",
  },
];

/** What must never be in the product. Kept names do not excuse these. */
export const DENIED: readonly (KeptName & {
  /** An address that may be named, but never called. */
  readonly allowedInAttribution?: true;
})[] = [
  { pattern: /pk_live_Y2xlcmsudDMuY29kZXMk/, reason: "T3's Clerk key" },
  // A key is the Base64 form of its host. These two are clerk.notcodex.bpro.dev and clerk.invalid.
  {
    pattern: /pk_live_(?!Y2xlcmsu(?:bm90Y29kZXguYnByby5kZXYk|aW52YWxpZCQ=))[A-Za-z0-9+/=]{12,}/,
    reason: "a Clerk key that is not ours",
  },
  { pattern: /hzxSgY2cH10sDU2r/, reason: "T3's Clerk OAuth client" },
  { pattern: /d763fcb8-d37c-41ea-a773-b54a0ab4a454/, reason: "T3's Expo project" },
  { pattern: /ARK85ZXQ4Z/, reason: "T3's Apple team" },
  { pattern: /6787819824/, reason: "T3's App Store app" },
  {
    pattern: new RegExp(T3_ANDROID_CERTIFICATES.map((id) => id.slice(0, 29)).join("|")),
    reason: "T3's Android signing certificate",
  },
  { pattern: /phc_[A-Za-z0-9]{20,}/, reason: "a PostHog project key" },
  { pattern: /xaat-[0-9a-f]{8}-/, reason: "an Axiom token" },
  { pattern: /\bt3\.(?:codes|tools)\b/i, reason: "a T3 host", allowedInAttribution: true },
  { pattern: /\b[\w-]*\.?pinglabs\.(?:workers\.dev|com)\b/, reason: "a T3 host" },
  { pattern: /com\.t3tools\b/, reason: "a T3 app id" },
  { pattern: /discord\.gg\/jn4EGJjrvv/, reason: "T3's Discord" },
  {
    pattern: /pingdotgg\/(?:t3code|homebrew-t3code)/i,
    reason: "T3's repository",
    allowedInAttribution: true,
  },
  { pattern: /M\s*33\.4509[\s,]+93\s*V\s*47\.56/, reason: "the T3 logo" },
  { pattern: /█{10} █{8}|#{10} #{8}/, reason: "the T3 logo in block characters" },
];

/**
 * What our layer removes from the app. The import does not check these, because `vendor/t3code`
 * still holds them. The relay keeps its code for T3 Chat accounts, which is off without a secret.
 */
export const DENIED_IN_APP: readonly (KeptName & { readonly files: RegExp })[] = [
  {
    pattern: /t3\.chat\b|T3 Chat\b|T3CHAT_SUBSCRIPTION/,
    reason: "an offer of T3 Chat",
    files:
      /^(?:apps\/[^/]+\/src\/(?!cloud\/managedRelayState\.ts|.*\.test\.).*\.tsx?|packages\/client-runtime\/src\/relay\/errorPresentation\.ts)$/,
  },
];

/** The import tool itself. */
export const TABLE_FILES: readonly RegExp[] = [/^scripts\/upstream\//];

/** Files that state where the code comes from. They may say T3 Code. */
export const ATTRIBUTION_FILES: readonly RegExp[] = [
  /^(?:NOTICE|README|TRADEMARKS|CONTRIBUTING|SECURITY|ROADMAP|AGENTS)\.md$/,
  /^LICENSE$/,
  /^docs\/upstream\//,
  /^apps\/marketing\//,
  /^third-party-licenses\.config\.json$/,
];
