import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { isSiteImage, isSitePath } from "@/lib/links";

/**
 * Renders admin-edited Markdown. Raw HTML in the source is NOT rendered
 * (react-markdown's default), so page content can't inject scripts.
 * Works in server and client components (used by the admin preview).
 */
/**
 * "##Heading" (no space) is a heading people mean, so give it the space
 * Markdown needs. Only for two or more #, so "#1 team" stays as typed.
 */
export const fixHeadings = (s: string) => s.replace(/^([ \t]{0,3}#{2,6})(?=[^#\s])/gm, "$1 ");

/** Text colors editors may use: only the site's own. {yellow}No refunds after Jan 3{/yellow} */
export const TEXT_COLORS = [
  { name: "green", label: "Green" },
  { name: "yellow", label: "Yellow" },
  { name: "blue", label: "Blue" },
  { name: "pink", label: "Pink" },
] as const;
const COLOR_HREF = "#nffl-color-";

/**
 * {yellow}…{/yellow} → a link to "#nffl-color-yellow", which the renderer below turns
 * into colored text (so no raw HTML is ever allowed). Stays inside one paragraph.
 */
export const colorize = (s: string) =>
  s.replace(/\{(green|yellow|blue|pink)\}((?:(?!\n\s*\n)[\s\S])*?)\{\/\1\}/g, (_m, c: string, text: string) => `[${text.replace(/[[\]]/g, "\\$&")}](${COLOR_HREF}${c})`);

/** legal: waivers and forms (regular-weight text, headings sized for the box). */
export function Markdown({ source, legal = false }: { source: string; legal?: boolean }) {
  return (
    <div className={legal ? "prose legal" : "prose"}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a({ href = "", children }) {
            if (href.startsWith(COLOR_HREF)) {
              // Waivers and forms stay plain (they're shown on light backgrounds too).
              return legal ? <>{children}</> : <span className={`tc-color ${href.slice(COLOR_HREF.length)}`}>{children}</span>;
            }
            if (isSitePath(href)) return <Link href={href}>{children}</Link>;
            const safe = /^(https?:|mailto:|tel:)/i.test(href) ? href : undefined;
            return (
              <a href={safe} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
          // Only the site's own pictures (e.g. /images/…); no images from other sites.
          img({ src, alt }) {
            const url = typeof src === "string" ? src : "";
            if (!isSiteImage(url)) return null;
            // eslint-disable-next-line @next/next/no-img-element
            return <img src={url} alt={alt ?? ""} loading="lazy" />;
          },
          table({ children }) {
            return (
              <div className="table-wrap">
                <table>{children}</table>
              </div>
            );
          },
        }}
      >
        {colorize(fixHeadings(source))}
      </ReactMarkdown>
    </div>
  );
}
