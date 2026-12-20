const items = []
module.exports = {
  all() { return items },
  add(item) { items.push(item) },
}
