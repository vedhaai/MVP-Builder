export interface Config {
  port: number;
  databaseUrl: string;
  production: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env["PORT"] ?? 4000),
    databaseUrl: env["DATABASE_URL"] ?? "postgres://postgres:postgres@localhost:5432/app",
    production: env["NODE_ENV"] === "production",
  };
}
