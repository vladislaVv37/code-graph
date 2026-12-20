function total(list) {
  return list.length
}
function notify(target) {
  target.emit("x")
  target.send("y")
}
function scan(list) {
  return list.find(Boolean)
}
module.exports = { total, notify, scan }
