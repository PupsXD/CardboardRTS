if (new URLSearchParams(location.search).get("mode") === "front") {
  void import("./front/main");
} else {
  const fonts = document.createElement("link");
  fonts.rel = "stylesheet";
  fonts.href =
    "https://fonts.googleapis.com/css2?family=Golos+Text:wght@400;500;600;700&family=Literata:opsz,wght@7..72,600;7..72,700&display=swap";
  document.head.append(fonts);
  void import("./main");
}
