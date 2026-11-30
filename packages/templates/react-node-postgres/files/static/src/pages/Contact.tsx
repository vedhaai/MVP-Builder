import { SiteLayout } from "../components/SiteLayout";
import { mailtoLink, site } from "../content/site";

export function Contact() {
  return (
    <SiteLayout>
      <div className="stack">
        <h1>Contact</h1>
        <p>Write to us and we will reply by email.</p>
        <p>
          <a className="btn" href={mailtoLink(site.contact.email, `Hello ${site.name}`, "")}>
            Email {site.contact.email}
          </a>
        </p>
      </div>
    </SiteLayout>
  );
}
