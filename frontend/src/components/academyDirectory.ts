import type { LatLng, Place } from "../types/driveUp";
import { validPoint } from "../map/geometry";
import directory from "./academy-directory.json";
import locationDirectory from "./academy-locations.json";

export const courseLabels = {
  auto2: "2종 자동",
  auto1: "1종 자동",
  manual1: "1종 수동",
} as const;
export type AcademyCourse = keyof typeof courseLabels;

export type Academy = {
  id: string;
  region: string;
  name: string;
  address: string;
  contact: string;
  location?: LatLng;
  fees: Record<AcademyCourse, number | null>;
};

type PoliceAcademy = [
  number,
  string,
  string,
  string,
  string,
  number | null,
  number | null,
  number | null,
];

type Region = { code: string; name: string };

export const nationwide: Region = { code: "all", name: "전국" };
const administrativeRegions: readonly Region[] = directory.regions.map(
  ([code, name]) => ({
    code,
    name,
  }),
);
export const academyRegions = [nationwide, ...administrativeRegions];
export const academyProvinces = administrativeRegions.filter(
  ({ name }) => !name.includes(" "),
);
export type AcademyRegion = Region;
export const anseong = academyRegions.find(({ code }) => code === "41550")!;
export const policeBulletin = directory.source.feeSource;
export const feePeriod = `${directory.source.year}년 ${directory.source.firstMonth}~${directory.source.lastMonth}월`;

const shortProvinces: Record<string, string> = {
  서울특별시: "서울",
  부산광역시: "부산",
  대구광역시: "대구",
  인천광역시: "인천",
  대전광역시: "대전",
  울산광역시: "울산",
  세종특별자치시: "세종",
  경기도: "경기",
  강원특별자치도: "강원",
  충청북도: "충북",
  충청남도: "충남",
  전북특별자치도: "전북",
  전남광주통합특별시: "전남 광주",
  경상북도: "경북",
  경상남도: "경남",
  제주특별자치도: "제주",
};

function searchable(value: string) {
  return value.normalize("NFC").toLocaleLowerCase("ko").replace(/\s+/g, "");
}

export function matchesRegion(region: Region, query: string) {
  const [province, district = ""] = region.name.split(" ");
  const queryParts = query.trim().split(/\s+/).map(searchable);
  const names = searchable(
    `${region.name} ${shortProvinces[province] ?? ""} ${district}`,
  );
  return queryParts.every((part) => names.includes(part));
}

export function regionLabel(region: Region) {
  if (region.code === nationwide.code) return nationwide.name;
  const [province, district] = region.name.split(" ");
  if (!district) return `${shortProvinces[province] ?? province} 전체`;
  if (district.endsWith("구")) {
    const city =
      province === "전남광주통합특별시" ? "광주" : shortProvinces[province];
    return `${city ?? province} ${district}`;
  }
  return `${district} 전체`;
}

export function includesRegion(scope: string, schoolRegion: string) {
  if (scope === nationwide.code) return true;
  return scope.endsWith("000")
    ? schoolRegion.startsWith(scope.slice(0, 2))
    : schoolRegion === scope;
}

function academyName(value: string) {
  return searchable(
    value.replace(/\([^)]*\)|자동차|운전면허|운전|전문|학원/g, ""),
  );
}

function buildingAddress(value: string) {
  const normalized = value
    .split(",")[0]
    .replace(/([로길])\s+(\d+번길)/g, "$1$2");
  const match = normalized.match(
    /([가-힣\d]+(?:로|길))\s*(\d+(?:-\d+)?)(?=\s|$)/,
  );
  return match ? searchable(match[1] + match[2]) : "";
}

export function academyPlaceQuery(school: Academy) {
  const district = academyRegions
    .find(({ code }) => code === school.region)
    ?.name.split(" ")
    .at(-1);
  return [district, academyName(school.name), "자동차운전학원"]
    .filter(Boolean)
    .join(" ");
}

export function matchAcademyPlace(
  school: Academy,
  candidates: readonly Place[],
) {
  const district = academyRegions
    .find(({ code }) => code === school.region)
    ?.name.split(" ")
    .at(-1);
  const address = buildingAddress(school.address);
  const name = academyName(school.name);
  if (!district || !address || !name) return null;
  const matches = candidates.filter(
    (place) =>
      validPoint(place) &&
      place.address.split(/\s+/).includes(district) &&
      academyName(place.name) === name &&
      /운전.*학원|자동차.*학원/.test(place.name) &&
      address === buildingAddress(place.address),
  );
  if (matches.length !== 1) return null;
  return { latitude: matches[0].latitude, longitude: matches[0].longitude };
}

// Hand-verified map pins from the schools' own directions pages.
// Preserving these coordinates also keeps the GPS radius filter independent of a map API.
const anseongPins: Record<string, { location: LatLng; contact?: string }> = {
  공도삼성: { location: { latitude: 36.999998, longitude: 127.187661 } },
  안성신진: {
    location: { latitude: 36.985866, longitude: 127.271109 },
    contact: "031-674-5454",
  },
};

const verifiedDirectory: {
  locations: Readonly<Record<string, readonly number[]>>;
  campusAddresses?: Readonly<Record<string, string>>;
} | null =
  locationDirectory.source.feeSha256 === directory.source.feeSha256
    ? locationDirectory
    : null;

export const academies: readonly Academy[] = (
  directory.schools as PoliceAcademy[]
).map(([serial, region, name, address, contact, auto2, auto1, manual1]) => {
  const verified = region === anseong.code ? anseongPins[name] : undefined;
  const id = region + "-" + serial;
  const coordinates = verifiedDirectory?.locations[id];
  return {
    id,
    region,
    name,
    address: verifiedDirectory?.campusAddresses?.[id] ?? address,
    contact: verified?.contact ?? contact,
    location:
      verified?.location ??
      (coordinates
        ? { longitude: coordinates[0], latitude: coordinates[1] }
        : undefined),
    fees: { auto2, auto1, manual1 },
  };
});
