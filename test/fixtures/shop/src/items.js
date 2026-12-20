const { priceOf } = require("./price")
const store = require("./store")
function listItems(req, res) {
  res.json(store.all().map((item) => priceOf(item)))
}
function addItem(req, res) {
  store.add(req.body)
  res.end()
}
module.exports = { listItems, addItem }
