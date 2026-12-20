(function (S) {
  "use strict";
  const paths = {
    research:"M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM14 17.5H21M17.5 14V21",
    focus:"M3 9V4H8M16 4H21V9M21 15V20H16M8 20H3V15M7 10H17M7 14H14",
    book:"M12 6Q7 3 2 5V19Q7 17 12 20Q17 17 22 19V5Q17 3 12 6V20",
    watch:"M2 12Q12 -3 22 12Q12 27 2 12ZM15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12",
    queue:"M4 5H20M4 12H13M4 19H13M17 11L22 15L17 19Z",
    play:"M6 4L20 12L6 20Z",
    migration:"M3 7H20L16 3M21 17H4L8 21M20 7L16 11M4 17L8 13",
    margin:"M4 3H20V15L14 21H4ZM8 8H16M8 12H11",
    close:"M6 6L18 18M6 18L18 6",
    add:"M12 5V19M5 12H19",
    chevron:"M6 9L12 15L18 9",
    more:"M5 12h.3M12 12h.3M19 12h.3",
    settings:"M9 4L10 2H14L15 4L18 5L20 5L22 9L20 11V13L22 15L20 19L17 18L15 20L14 22H10L9 20L7 18L4 19L2 15L4 13V11L2 9L4 5L7 5Z M16 12A4 4 0 1 0 8 12A4 4 0 1 0 16 12Z",
    panel:"M5 4H19Q21 4 21 6V18Q21 20 19 20H5Q3 20 3 18V6Q3 4 5 4ZM15 4V20M7 9L10 12L7 15",
    import:"M12 3V15M7 10L12 15L17 10M4 15V19Q4 21 6 21H18Q20 21 20 19V15",
    page:"M6 2H14L19 7V22H5V2ZM14 2V8H19M9 12H15M9 16H13",
    translate:"M3 6H15M9 3V6M13 6Q11 14 3 17M5 9Q7 13 11 15M12 21L17 9L22 21M14 17H20",
    explain:"M9 17C9 14 5 14 5 9A7 7 0 1 1 19 9C19 14 15 14 15 17ZM10 21H14M12 12V17",
    summarize:"M4 5H20M4 10H14M4 15H10M4 20H8M17 12Q17.5 16.5 22 17Q17.5 17.5 17 22Q16.5 17.5 12 17Q16.5 16.5 17 12Z",
    chat:"M5 4H19Q21 4 21 7V15Q21 18 18 18H10L4 22V18Q2 18 2 15V7Q2 4 5 4ZM7 9H16M7 13H13",
    agent:"M4 4H20Q22 4 22 6V18Q22 20 20 20H4Q2 20 2 18V6Q2 4 4 4ZM6 9L9 12L6 15M12 15H17",
    history:"M3 11A9 9 0 1 1 5 18M3 5V11H9M12 7V12L16 14",
    send:"M12 20V4M5 11L12 4L19 11",
    stop:"M6 6H18V18H6Z",
    copy:"M9 9H21V21H9ZM15 5V3H3V15H5",
    fork:"M6 7A2 2 0 1 0 6 3A2 2 0 1 0 6 7ZM6 17V7M6 21A2 2 0 1 0 6 17A2 2 0 1 0 6 21ZM18 7A2 2 0 1 0 18 3A2 2 0 1 0 18 7ZM18 7Q18 13 12 13Q6 13 6 17",
    note:"M4 3H20V15L14 21H4ZM14 21V15H20M8 8H16M8 12H11",
    edit:"M4 16L17 3L21 7L8 20L3 21ZM14 6L18 10",
    archive:"M3 4H21V9H3ZM5 9V20H19V9M10 13H14",
    restore:"M4 9H14A6 6 0 0 1 14 21H9M9 4L4 9L9 14",
    delete:"M3 6H21M9 6V3H15V6M5 6L6 21H18L19 6M10 10V17M14 10V17",
    search:"M17 10A7 7 0 1 1 3 10A7 7 0 1 1 17 10ZM15 15L21 21",
    online:"M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12ZM2 12H22M12 2C6 7 6 17 12 22C18 17 18 7 12 2",
    tag:"M3 4V12L13 22L22 13L12 3H3ZM8 9A1 1 0 1 0 8 7A1 1 0 1 0 8 9Z",
    folder:"M2 5H10L13 8H22V20H2ZM2 10H22",
    refresh:"M3 10A9 9 0 0 1 19 6L21 9M21 4V9H16M21 14A9 9 0 0 1 5 18L3 15M3 20V15H8",
    endpoint:"M3 4H21V10H3ZM3 14H21V20H3ZM7 7H8M7 17H8",
    quote:"M10 6Q4 7 4 13V18H10V12H7Q7 10 10 9ZM20 6Q14 7 14 13V18H20V12H17Q17 10 20 9Z",
    effort:"M4 18V14M9 18V10M14 18V6M19 18V3",
    check:"M4 12L9 17L20 6",
    arrow:"M4 12H20M14 6L20 12L14 18"
  };
  S.icon = (doc,name,size=16) => {
    const svg = doc.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox", name==="logo" ? "0 0 32 32" : "0 0 24 24");
    svg.setAttribute("aria-hidden","true");
    svg.style.cssText = "width:"+size+"px;height:"+size+"px;flex:none;display:inline-block;vertical-align:middle;pointer-events:none";
    const path = (d,fill="none") => {
      const p=doc.createElementNS(svg.namespaceURI,"path");
      p.setAttribute("d",d);
      p.setAttribute("fill",fill);
      svg.appendChild(p);
    };
    if(name==="logo") {
      path("M9 0H23Q32 0 32 9V23Q32 32 23 32H9Q0 32 0 23V9Q0 0 9 0","#087769");
      path("M5 8Q10 8 15 12V25Q10 21 5 21Z","#a1eed0");
      path("M17 15Q21 11 27 11V22Q21 22 17 26Z M18 3Q18.8 8 23 8.5Q18.8 9 18 13Q17.2 9 13 8.5Q17.2 8 18 3","#fff");
    } else {
      svg.setAttribute("stroke","currentColor");
      svg.setAttribute("stroke-linecap","round");
      svg.setAttribute("stroke-linejoin","round");
      svg.setAttribute("stroke-width",name==="more"?"4":"1.8");
      path(paths[name]);
    }
    return svg;
  };
})(Scholar);
