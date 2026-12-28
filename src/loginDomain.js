// src/loginDomain.js
// The app has usernames and Supabase signs people in by email address, so a
// login is stored as username@<domain>. The address only identifies: nothing
// should ever be sent to it, and it holds no personal information.
//
// The first domain, athlete.app, is somebody else's. If this Supabase project
// could send mail, whoever owns it would receive password resets for every
// account, and anyone may ask for one with the public key. Logins therefore
// move to a subdomain of ours that gets no mail, in two steps:
//
//   1. The app finds a login at either domain. Every copy of it has to know
//      both before anything moves: the site, the ios branch and iPhone builds.
//   2. DOMAIN becomes OUR_DOMAIN. New logins are made there, and
//      netlify/functions/login-domain.js moves the others within the hour.
//
// A version from before step 1 can't sign anyone in after step 2, so don't go
// back that far. Once the function reports none left, it and FIRST_DOMAIN can go.
export const FIRST_DOMAIN = "athlete.app";
export const OUR_DOMAIN = "users.0vertrained.com";

const DOMAIN = FIRST_DOMAIN;

/** The domain logins are made at, from the environment's setting if it has one. */
export const loginDomain = (configured) => String(configured || "").trim().toLowerCase() || DOMAIN;

const local = (username) => String(username).trim().toLowerCase();

/** The address a new login is made with. */
export const loginAddress = (username, configured) => `${local(username)}@${loginDomain(configured)}`;

/** Every address a login may be stored at, the likeliest first. */
export const loginAddresses = (username, configured) =>
  [...new Set([loginDomain(configured), OUR_DOMAIN, FIRST_DOMAIN])].map((domain) => `${local(username)}@${domain}`);
