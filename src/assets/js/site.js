(function () {
  var toggle = document.querySelector(".nav-toggle");
  var nav = document.getElementById("site-nav");
  if (toggle && nav) {
    toggle.addEventListener("click", function () {
      var open = nav.classList.toggle("is-open");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }

  var storageKey = "dispatchcove-affiliate-subs";
  var pageParams = new URLSearchParams(window.location.search);
  var incoming = {
    sub1: pageParams.get("sub1") || pageParams.get("gclid") || "",
    sub2: pageParams.get("sub2") || pageParams.get("keyword") || "",
    sub3: pageParams.get("sub3") || pageParams.get("campaignid") || pageParams.get("utm_campaign") || "",
    sub4: pageParams.get("sub4") || pageParams.get("adgroupid") || "",
    sub5: pageParams.get("sub5") || pageParams.get("creative") || pageParams.get("utm_content") || ""
  };
  var saved = {};
  try {
    saved = JSON.parse(sessionStorage.getItem(storageKey) || "{}");
  } catch (error) {
    saved = {};
  }
  var tracking = {
    sub1: incoming.sub1 || saved.sub1 || "",
    sub2: incoming.sub2 || saved.sub2 || "",
    sub3: incoming.sub3 || saved.sub3 || "",
    sub4: incoming.sub4 || saved.sub4 || "",
    sub5: incoming.sub5 || saved.sub5 || ""
  };
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(tracking));
  } catch (error) {
    /* The current page can still append what it already has. */
  }

  // Affiliate click measurement (2026-12-17): every affiliate outbound click
  // fires affiliate_outbound_click with the affiliate, the source page, and
  // the CTA position, so Search Console impressions can be crossed with the
  // clicks that actually leave for Grow Trucking, OneWayBIT, and CFX. The
  // event goes through gtag, so the cookie-consent default in base.njk
  // (analytics denied until the reader accepts) keeps applying.
  function affiliateName(link) {
    var named = link.getAttribute("data-affiliate") || link.getAttribute("data-product") || "";
    if (named) return named;
    var href = (link.getAttribute("href") || "").toLowerCase();
    if (href.indexOf("growtrucking.com") !== -1) return "Grow Trucking";
    if (href.indexOf("onewaybit.com") !== -1) return "OneWayBIT";
    if (href.indexOf("cfxfactor.com") !== -1) return "CFX Factoring";
    try { return new URL(link.href).hostname.replace(/^www\./, ""); } catch (e) { return ""; }
  }
  function ctaPosition(link) {
    var declared = link.getAttribute("data-cta-position") || "";
    if (declared) return declared;
    var box = link.closest ? link.closest("aside, .tool-card, .product") : null;
    var cls = box ? (box.className || "") : "";
    var variant = cls.match(/(grow|oneway|cfx)-banner--(intro|mid|end|slim|wide)/);
    if (variant) return "banner-" + variant[2];
    if (/tool-card--sponsored/.test(cls) || /tool-card--sponsored/.test(link.className || "")) return "tools-card";
    if (box) return "product-box";
    return "in-text";
  }
  var affiliateLinks = document.querySelectorAll("a.affiliate-link[href], a[rel~='sponsored'][href]");
  affiliateLinks.forEach(function (link, index) {
    var href = link.getAttribute("href") || "";
    if (!/^https?:\/\//i.test(href)) return;
    var extra = [];
    Object.keys(tracking).forEach(function (key) {
      if (tracking[key] && href.indexOf(key + "=") === -1) {
        extra.push(encodeURIComponent(key) + "=" + encodeURIComponent(tracking[key]));
      }
    });
    if (extra.length) {
      link.setAttribute("href", href + (href.indexOf("?") === -1 ? "?" : "&") + extra.join("&"));
    }
    link.addEventListener("click", function () {
      if (typeof window.gtag === "function") {
        var affiliate = affiliateName(link);
        window.gtag("event", "affiliate_outbound_click", {
          link_url: link.href,
          link_text: (link.textContent || "").trim().replace(/\s+/g, " ").slice(0, 100),
          product_name: affiliate,
          affiliate_name: affiliate,
          page_path: window.location.pathname,
          page_location: window.location.href,
          page_title: document.title,
          cta_position: ctaPosition(link),
          cta_index: index + 1,
          transport_type: "beacon"
        });
      }
    });
  });

  // Video facade (fix 2026-12-25): the facade is a plain link to YouTube
  // for no-JS readers, but with JS the click must play inline inside the
  // article instead of sending the visitor to YouTube. The iframe only
  // loads on click (light embed) and rel=0 keeps related videos to the
  // channel's own uploads.
  document.querySelectorAll(".yt-facade a[data-yt], a.yt-play[data-yt]").forEach(function (link) {
    link.addEventListener("click", function (event) {
      var id = link.getAttribute("data-yt");
      if (!id) return;
      event.preventDefault();
      var box = link.closest ? link.closest(".yt-facade") : null;
      if (!box) box = link.parentElement;
      if (!box) return;
      var iframe = document.createElement("iframe");
      iframe.src = "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(id) + "?autoplay=1&playsinline=1&rel=0";
      iframe.title = link.getAttribute("aria-label") || "Video";
      iframe.setAttribute("allow", "accelerometer; autoplay; encrypted-media; picture-in-picture; web-share");
      iframe.setAttribute("allowfullscreen", "");
      iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
      iframe.style.width = "100%";
      iframe.style.height = "100%";
      iframe.style.border = "0";
      iframe.style.display = "block";
      box.textContent = "";
      box.appendChild(iframe);
    });
  });

})();

