import { clerkMiddleware } from '@clerk/nextjs/server';

/**
 * Clerk's session handling for every request (D1). Which pages need a signed-in user is checked in
 * those pages and layouts with auth.protect() (Clerk 7: resource-based checks, not path matching).
 * The API checks the session token on every request as well; that is the real security check.
 */
export default clerkMiddleware();

export const config = {
  matcher: [
    // Every route except Next.js internals and static files (Clerk's recommended matcher).
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
  ],
};
