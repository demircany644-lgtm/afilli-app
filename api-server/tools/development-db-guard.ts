type DatabaseEnvironment = NodeJS.ProcessEnv;

export function assertDevelopmentDatabaseTarget(
  operation: string,
  env: DatabaseEnvironment = process.env,
): void {
  if (
    env.NODE_ENV === 'production'
    || env.REPLIT_DEPLOYMENT === '1'
    || !env.REPLIT_DEV_DOMAIN
  ) {
    throw new Error(`${operation} is restricted to the Replit development database.`);
  }
}
