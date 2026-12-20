const { round } = require("./util")
// Цена товара с наценкой.
function priceOf(item) {
  return round(base(item) * 1.2)
}
function base(item) {
  return item.price
}
module.exports = { priceOf }
