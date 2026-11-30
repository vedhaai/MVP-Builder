import { Link } from "react-router-dom";
import { SiteLayout } from "../components/SiteLayout";
import { site } from "../content/site";

/**
 * Placeholder home page. The design-tokens story replaces it with the layout concept in
 * openspec/design-system.md: open with the most characteristic thing in the product's world,
 * with real copy, not a generic hero.
 */
export function Home() {
  return (
    <SiteLayout>
      <section className="stack stack-lg">
        <div className="stack">
          <h1 className="home-title">{site.name}</h1>
          <p className="home-lede">{site.description}</p>
        </div>
        <div className="row home-actions">
          <Link to="/contact" className="btn">
            Get in touch
          </Link>
          <Link to="/about" className="btn btn-secondary">
            Learn more
          </Link>
        </div>
      </section>
      <section aria-labelledby="highlights" className="stack">
        <h2 id="highlights">Highlights</h2>
        <ul className="site-features">
          {site.features.map((f) => (
            <li key={f.title} className="card stack stack-sm">
              <h3>{f.title}</h3>
              <p>{f.body}</p>
            </li>
          ))}
        </ul>
      </section>
    </SiteLayout>
  );
}
