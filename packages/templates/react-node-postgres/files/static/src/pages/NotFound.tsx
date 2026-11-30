import { Link } from "react-router-dom";
import { SiteLayout } from "../components/SiteLayout";

export function NotFound() {
  return (
    <SiteLayout>
      <div className="stack">
        <h1>Page not found</h1>
        <p>That address does not exist on this site.</p>
        <p>
          <Link to="/" className="btn btn-secondary">
            Back to the home page
          </Link>
        </p>
      </div>
    </SiteLayout>
  );
}
