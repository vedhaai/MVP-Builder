import { SiteLayout } from "../components/SiteLayout";
import { site } from "../content/site";

export function About() {
  return (
    <SiteLayout>
      <div className="stack">
        <h1>About {site.name}</h1>
        <p>{site.description}</p>
      </div>
    </SiteLayout>
  );
}
