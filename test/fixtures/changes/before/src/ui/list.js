import { legacyList, listUsers } from "../services/user.js"

export function showUsers() {
  const total = legacyList().length
  return listUsers(0).map((user) => `${user.name} of ${total}`)
}
