/** @type {import('next').NextConfig} */
const nextConfig = {
  // The browser only talks to this origin; /api/* is proxied to the API so cookies stay first-party.
  async rewrites() {
    const api = process.env.API_URL ?? "http://localhost:4000";
    return [{ source: "/api/:path*", destination: `${api}/:path*` }];
  },
};

export default nextConfig;
