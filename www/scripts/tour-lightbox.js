/* Bildanzeige der statischen Tourseiten unter /tourpack/<id>/
 * (eigene Datei, damit die Seiten ohne eingebettetes Skript auskommen
 * und eine strenge Content-Security-Policy möglich ist) */
(function () {
  var lb = document.getElementById("lightbox");
  var lbImg = document.getElementById("lightboxImg");
  if (!lb || !lbImg) return;
  function close() { lb.style.display = "none"; lbImg.src = ""; }
  document.querySelectorAll("[data-lightbox]").forEach(function (img) {
    img.addEventListener("click", function () { lbImg.src = img.src; lb.style.display = "flex"; });
  });
  lb.addEventListener("click", close);
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && lb.style.display === "flex") close();
  });
})();
