/** What the API may show about a user. The password hash is never part of it. */
export interface PublicUser {
  id: string;
  email: string;
  username: string;
  createdAt: Date;
}
