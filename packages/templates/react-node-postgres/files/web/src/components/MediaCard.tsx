import type { ReactNode } from "react";

/**
 * A card led by an image (or, with no image, a gradient field), then a title, meta line and an action.
 * Give real images a meaningful alt; decorative ones an empty alt.
 */
export function MediaCard({ image, alt = "", title, meta, action }: { image?: string; alt?: string; title: string; meta?: string; action?: ReactNode }) {
  return (
    <article className="card media-card">
      <div className="media-card-image">{image ? <img src={image} alt={alt} loading="lazy" /> : <span className="media-card-fallback" aria-hidden="true" />}</div>
      <div className="stack stack-sm">
        <h3>{title}</h3>
        {meta && <p className="muted text-sm">{meta}</p>}
        {action}
      </div>
    </article>
  );
}
