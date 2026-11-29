import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { SiteNav } from "@/components/site-nav";
import { LEAGUE_NAME } from "@/lib/brand";
import { PAGES, serverGet, type SiteInfo } from "@/lib/server-api";

/** Built-in page, always under More (computers) and in the footer. */
const COACHES_HONOR_LINK = { href: "/coaches-honor", label: "Coaches Honor" };
import "./globals.css";

/** Where share images and links point: nfflag.com for the production branch, staging otherwise. */
const SITE_URL =
  process.env.VERCEL_GIT_COMMIT_REF === "production" ? "https://nfflag.com" : process.env.VERCEL ? "https://staging.nfflag.com" : "http://localhost:3000";
const SHARE_IMAGE = {
  url: `${SITE_URL}/share-card.jpg`,
  width: 1200,
  height: 630,
  alt: "North Florida Flag League: youth flag football for boys and girls in Jacksonville, FL",
};
const DESCRIPTION = "Youth flag football for boys and girls in North Florida. Football, fun, development, community.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: LEAGUE_NAME, template: `%s | NFFL` },
  description: DESCRIPTION,
  // Link previews (texts, Facebook, X). A full address on purpose: Vercel builds the production
  // branch as a "preview", and Next would otherwise point the image at its protected preview URL.
  openGraph: { type: "website", siteName: LEAGUE_NAME, title: LEAGUE_NAME, description: DESCRIPTION, url: "/", locale: "en_US", images: [SHARE_IMAGE] },
  twitter: { card: "summary_large_image", title: LEAGUE_NAME, description: DESCRIPTION, images: [SHARE_IMAGE] },
  // Favicon: app/icon.svg; home-screen icon: app/apple-icon.png (picked up automatically).
};

export const viewport: Viewport = { themeColor: "#011322" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Banner + contact details, edited in the admin portal (refreshes about every minute).
  const site = await serverGet<SiteInfo>("/site");
  const banner = site?.announcement;
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Teko:wght@300;500;600;700&family=Barlow+Semi+Condensed:wght@400;500;600;700;800&display=swap"
        />
      </head>
      <body>
        {banner && (
          <div className="announce" role="region" aria-label="Announcement">
            <div className="container">
              <span>{banner.message}</span>
              {banner.linkHref && banner.linkText && (
                <Link href={banner.linkHref}>{banner.linkText} →</Link>
              )}
            </div>
          </div>
        )}
        <header className="site-header">
          <div className="inner">
            <Link href="/" className="brand" aria-label={`${LEAGUE_NAME} home`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/images/nffl-logo.svg" alt="" className="logo-outline" width={70} height={54} />
              <span>
                North Florida
                <br />
                Flag League
              </span>
            </Link>
            <SiteNav extra={[COACHES_HONOR_LINK, ...(site?.links?.menu ?? [])]} />
          </div>
        </header>
        <div className="site-main">{children}</div>
        <footer className="site-footer">
          <div className="container footer-top">
            <div className="footer-brand">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/images/nffl-logo.svg" alt="" className="logo-outline" width={52} height={40} />
              <div>
                <strong>{LEAGUE_NAME}</strong>
                <span>Football · Fun · Development · Community</span>
              </div>
            </div>
            <nav aria-label="Footer" className="footer-links">
              {PAGES.map((p) => (
                <Link key={p.slug} href={`/${p.slug}`}>
                  {p.label}
                </Link>
              ))}
              <Link href={COACHES_HONOR_LINK.href}>{COACHES_HONOR_LINK.label}</Link>
              {site?.links?.footer.map((l) => (
                <Link key={l.href} href={l.href}>
                  {l.label}
                </Link>
              ))}
            </nav>
            {(site?.contact.publicEmail || site?.contact.phone) && (
              <div className="footer-contact">
                {site.contact.publicEmail && <a href={`mailto:${site.contact.publicEmail}`}>{site.contact.publicEmail}</a>}
                {site.contact.phone && <a href={`tel:${site.contact.phone.replace(/[^\d+]/g, "")}`}>{site.contact.phone}</a>}
              </div>
            )}
          </div>
          <div className="container footer-bottom">
            © {new Date().getFullYear()} {LEAGUE_NAME}
          </div>
        </footer>
      </body>
    </html>
  );
}
