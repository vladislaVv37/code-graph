import { listUsers } from "../services/user.js"
import { findAll } from "../db/users.js"

export function showUsers() {
  const total = findAll().length
  return listUsers(0, total).map((user) => `${user.name} of ${total}`)
}
