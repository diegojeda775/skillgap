export interface WorkdaySite {
  name: string;
  /** From the careers site's address: https://<host>/<site>; the tenant is usually the host's first part. */
  host: string;
  tenant: string;
  site: string;
}

/**
 * A metro area: the places in it (to tell whether a job's location is near the user) and the
 * employers there whose careers sites aren't on any job board.
 */
export interface Metro {
  name: string;
  places: RegExp;
  workday: WorkdaySite[];
  /** governmentjobs.com agencies (governmentjobs.com/careers/<agency>) and their names. */
  govAgencies: Record<string, string>;
}

export const METROS: Metro[] = [
  {
    name: "Los Angeles",
    places:
      /los angeles|\bl\.?a\.?,? ca\b|santa monica|culver city|playa vista|el segundo|hawthorne|burbank|glendale|pasadena|torrance|venice|marina del rey|west hollywood|beverly hills|carson|van nuys|north hollywood|santa clarita|valencia|westlake village|calabasas|thousand oaks|redondo beach|manhattan beach|hermosa beach|sherman oaks|encino|woodland hills|chatsworth|northridge|downey|gardena|inglewood|commerce|el monte|alhambra|monterey park|san gabriel|arcadia|monrovia|compton|lawndale|simi valley|san fernando|universal city|studio city|long beach|reseda|tarzana|canoga park|sun valley|la canada|la cañada/i,
    workday: [
      { name: "Snap", host: "snapchat.wd1.myworkdayjobs.com", tenant: "snapchat", site: "snap" },
      { name: "Northrop Grumman", host: "ngc.wd1.myworkdayjobs.com", tenant: "ngc", site: "Northrop_Grumman_External_Site" },
      { name: "Boeing", host: "boeing.wd1.myworkdayjobs.com", tenant: "boeing", site: "EXTERNAL_CAREERS" },
      { name: "Warner Bros. Discovery", host: "warnerbros.wd5.myworkdayjobs.com", tenant: "warnerbros", site: "global" },
      { name: "RTX", host: "globalhr.wd5.myworkdayjobs.com", tenant: "globalhr", site: "REC_RTX_Ext_Gateway" },
    ],
    govAgencies: {
      lacounty: "County of Los Angeles",
      lacity: "City of Los Angeles",
      longbeach: "City of Long Beach",
      pasadena: "City of Pasadena",
      santamonica: "City of Santa Monica",
      torranceca: "City of Torrance",
      burbank: "City of Burbank",
      glendaleca: "City of Glendale",
    },
  },
];

/** The metro area the user's city is in, if it's one listed above. */
export function metroFor(city: string | null | undefined) {
  return city ? METROS.find((m) => m.places.test(city)) : undefined;
}
