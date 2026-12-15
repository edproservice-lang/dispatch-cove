const emma = {
  id: "emma-collins",
  name: "Emma Collins",
  photo: "/assets/images/authors/emma-collins.webp",
  facebook: "https://www.facebook.com/640702682468839",
  instagram: "https://www.instagram.com/emmacollinswellness",
  instagramHandle: "emmacollinswellness",
  bio: "Emma Collins writes practical guides for Dispatch Cove on getting started in dispatch, freight factoring, and the rules and paperwork new dispatchers run into. The pieces explain the job first and are general information, not legal, tax, or financial advice.",
};

const nate = {
  id: "nate-brooks",
  name: "Nate Brooks",
  photo: "/assets/images/authors/nate-brooks.webp",
  facebook: "https://www.facebook.com/1380403155166888",
  instagram: "https://www.instagram.com/natebrookswrites",
  instagramHandle: "natebrookswrites",
  bio: "Nate Brooks writes practical guides for Dispatch Cove on load boards, owner-operators, and the day-to-day work of booking freight. The pieces explain the job first and are general information, not legal, tax, or financial advice.",
};

export const silos = {
  "getting-started": "emma-collins",
  factoring: "emma-collins",
  compliance: "emma-collins",
  "load-boards": "nate-brooks",
  "owner-operators": "nate-brooks",
  software: "nate-brooks",
};

export const byId = {
  "emma-collins": emma,
  "nate-brooks": nate,
};

export const all = [emma, nate];

export function assignAuthor(silo, slug = "") {
  if (silos[silo]) return silos[silo];
  const total = [...String(slug)].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  return total % 2 === 0 ? "emma-collins" : "nate-brooks";
}

export default { byId, all, silos, assignAuthor };
