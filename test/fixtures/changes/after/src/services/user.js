import { findPaged } from "../db/users.js"

/** Lists the users of one page. */
export function listUsers(page, size) {
  return findPaged(page).slice(0, size)
}

export function pageSize() {
  return 10
}

function formatDate(date) {
  return date.slice(0, 10)
}
