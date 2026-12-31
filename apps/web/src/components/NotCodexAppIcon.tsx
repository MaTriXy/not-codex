// The production icon, as GitHub shows the Not Codex app, whatever this build's channel.
import appIconUrl from "../../../../assets/prod/notcodex-black-web-apple-touch-180.png";

export function NotCodexAppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
