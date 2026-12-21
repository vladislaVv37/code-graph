import { pageSize } from "../services/user.js"

const USERS = [{ name: "Ann" }, { name: "Bo" }]

export function findAll() {
  return USERS.filter(Boolean)
}

export function findPaged(page) {
  return findAll().slice(page * pageSize(), (page + 1) * pageSize())
}
