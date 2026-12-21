import { findAll } from "../db/users.js"
import { byName } from "./sort.js"

/** Lists the users of one page. */
export function listUsers(page) {
  return byName(findAll()).slice(page * 10, page * 10 + 10)
}

export function legacyList() {
  return findAll()
}
