// src/loginDomain.js
// The app has usernames and Supabase signs people in by email address, so a
// login is stored as username@<domain>. The address only identifies: nothing
// should ever be sent to it, and it holds no personal information.
//
// The first domain, athlete.app, is somebody else's. If this Supabase project
// could send mail, whoever owns it would receive password resets for every
// account, and anyone may ask for one with the public key. Logins therefore
// move to a domain of ours:
//
//   1. Change DOMAIN below, or set VITE_AUTH_EMAIL_DOMAIN in the Netlify
//      environment and in .env.ios.local, and deploy.
//   2. netlify/functions/login-domain.js moves the existing logins within the
//      hour. Until each has moved, signing in finds it at the first domain.
//   3. Installed iPhone builds from before this file only know the first
//      domain. They stay signed in, and need a new build to sign in again.
//
// Once the function reports none left, it and FIRST_DOMAIN can go.
const DOMAIN = "athlete.app";

export const FIRST_DOMAIN = "athlete.app";

/** The domain logins are made at, from the environment's setting if it has one. */
export const loginDomain = (configured) => String(configured || "").trim().toLowerCase() || DOMAIN;

const local = (username) => String(username).trim().toLowerCase();

/** The address a new login is made with. */
export const loginAddress = (username, configured) => `${local(username)}@${loginDomain(configured)}`;

/** Every address a login may be stored at, the likeliest first. */
export const loginAddresses = (username, configured) =>
  [...new Set([loginDomain(configured), FIRST_DOMAIN])].map((domain) => `${local(username)}@${domain}`);
