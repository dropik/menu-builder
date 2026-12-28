// Run by mac.rs in the page to be printed. Empty while it is loading, then where each sheet starts and where the last one ends.
(function (height) {
  if (!document.body.offsetHeight || document.fonts.status !== 'loaded' || ![].every.call(document.images, function (i) { return i.complete })) return ''
  var boxes = [], starts = [0], end = document.body.offsetHeight, range = document.createRange()
  function add(r) { if (r.height) boxes.push([r.top, r.bottom]) }
  ;[].forEach.call(document.querySelectorAll('p'), function (p) { range.selectNodeContents(p); [].forEach.call(range.getClientRects(), add) })
  ;[].forEach.call(document.querySelectorAll('img, table'), function (e) { add(e.getBoundingClientRect()) })
  for (var top = 0; end - top > height + 3 && starts.length < 9; starts.push(top)) {
    // Moves up until no line, picture or table is cut; one that fills most of a sheet by itself has to be
    var cut = top + height
    for (var again = true; again;) {
      again = false
      boxes.forEach(function (b) { if (b[0] < cut - 0.5 && b[1] > cut + 0.5 && b[0] > top + height / 3) { cut = b[0]; again = true } })
    }
    top = cut
  }
  return starts.concat(end).join(' ')
})
