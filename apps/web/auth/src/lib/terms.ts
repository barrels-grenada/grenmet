/**
 * Where the Terms and Privacy Notice are published (#3419). Display only: the
 * versions never live in the web app. The API is the one source of the current
 * versions (`GET /auth/terms/current` for sign-up, `GET /auth/users/me/terms` for
 * the Agree screen), and the page posts back exactly what the API returned, so a
 * deploy that puts the web and the API one release apart can never lock anyone out.
 */
export const TERMS_URL = "https://barrels.gd/terms";
export const PRIVACY_URL = "https://barrels.gd/privacy";
