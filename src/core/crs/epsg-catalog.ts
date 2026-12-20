/** A bundled coordinate reference system definition. */
export interface CrsDef {
  /** EPSG code, or `null` for a user-supplied custom CRS. */
  code: number | null;
  /** Human readable name. */
  name: string;
  /** proj4 definition string (used for the maths). */
  proj4: string;
  /** OGC WKT1 text (used for the `.prj` file), or `null` when unavailable. */
  wkt: string | null;
}

/**
 * The key that identifies a resolved CRS, stored with a base point to notice a later CRS change.
 *
 * @param def - The CRS definition.
 * @returns `EPSG:<code>` for a catalogue entry, the PROJ string for a custom CRS.
 */
export function crsKeyOf(def: CrsDef): string {
  return def.code === null ? def.proj4 : `EPSG:${String(def.code)}`;
}

const GEOGCS_WGS84 =
  'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,' +
  'AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,' +
  'AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],' +
  'AUTHORITY["EPSG","4326"]]';

/**
 * Builds the WGS 84 / UTM entry for a zone.
 *
 * @param zone - UTM zone number, 1 to 60.
 * @param north - `true` for the northern hemisphere (EPSG 326xx), `false` for 327xx.
 * @returns The catalogue entry; WKT is generated from one template, matching epsg.io output.
 */
function utmDef(zone: number, north: boolean): CrsDef {
  const code = (north ? 32600 : 32700) + zone;
  const hemi = north ? "N" : "S";
  const centralMeridian = zone * 6 - 183;
  const falseNorthing = north ? 0 : 10000000;
  // Pattern verified against https://epsg.io/32648.wkt (north) and https://epsg.io/32748.wkt.
  const wkt =
    `PROJCS["WGS 84 / UTM zone ${String(zone)}${hemi}",${GEOGCS_WGS84},` +
    'PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],' +
    `PARAMETER["central_meridian",${String(centralMeridian)}],PARAMETER["scale_factor",0.9996],` +
    `PARAMETER["false_easting",500000],PARAMETER["false_northing",${String(falseNorthing)}],` +
    'UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],' +
    `AUTHORITY["EPSG","${String(code)}"]]`;
  return {
    code,
    name: `WGS 84 / UTM zone ${String(zone)}${hemi}`,
    proj4: `+proj=utm +zone=${String(zone)}${north ? "" : " +south"} +datum=WGS84 +units=m +no_defs`,
    wkt,
  };
}

const NAMED_DEFS: readonly CrsDef[] = [
  {
    // https://epsg.io/3414.proj4 and https://epsg.io/3414.wkt
    code: 3414,
    name: "SVY21 / Singapore TM",
    proj4:
      "+proj=tmerc +lat_0=1.36666666666667 +lon_0=103.833333333333 +k=1 +x_0=28001.642 " +
      "+y_0=38744.572 +ellps=WGS84 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
    wkt:
      'PROJCS["SVY21 / Singapore TM",GEOGCS["SVY21",DATUM["SVY21",SPHEROID["WGS 84",6378137,' +
      '298.257223563],TOWGS84[0,0,0,0,0,0,0]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],' +
      'UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4757"]],' +
      'PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",1.36666666666667],' +
      'PARAMETER["central_meridian",103.833333333333],PARAMETER["scale_factor",1],' +
      'PARAMETER["false_easting",28001.642],PARAMETER["false_northing",38744.572],' +
      'UNIT["metre",1,AUTHORITY["EPSG","9001"]],AUTHORITY["EPSG","3414"]]',
  },
  {
    // WKT: https://epsg.io/27700.wkt. epsg.io's proj4 uses the OSTN15 grid file
    // (+nadgrids=uk_os_OSTN15_NTv2_OSGBtoETRS.tif), which cannot be bundled or fetched, so
    // the proj4 string uses the 7-parameter Helmert OSGB36->WGS84 shift (EPSG:1314,
    // https://epsg.io/1314) instead, as in the proj4js definition of EPSG:27700. This is
    // accurate to about 5 m, not to the grid's centimetres. The WKT's grid EXTENSION is
    // replaced by the same TOWGS84 for consistency.
    code: 27700,
    name: "OSGB36 / British National Grid",
    proj4:
      "+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy " +
      "+towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489 +units=m +no_defs",
    wkt:
      'PROJCS["OSGB36 / British National Grid",GEOGCS["OSGB36",' +
      'DATUM["Ordnance_Survey_of_Great_Britain_1936",SPHEROID["Airy 1830",6377563.396,' +
      "299.3249646],TOWGS84[446.448,-125.157,542.06,0.15,0.247,0.842,-20.489]]," +
      'PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,' +
      'AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4277"]],PROJECTION["Transverse_Mercator"],' +
      'PARAMETER["latitude_of_origin",49],PARAMETER["central_meridian",-2],' +
      'PARAMETER["scale_factor",0.9996012717],PARAMETER["false_easting",400000],' +
      'PARAMETER["false_northing",-100000],UNIT["metre",1,AUTHORITY["EPSG","9001"]],' +
      'AXIS["Easting",EAST],AXIS["Northing",NORTH],AUTHORITY["EPSG","27700"]]',
  },
  {
    // https://epsg.io/2056.proj4 and https://epsg.io/2056.wkt
    code: 2056,
    name: "CH1903+ / LV95",
    proj4:
      "+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=2600000 " +
      "+y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs",
    wkt:
      'PROJCS["CH1903+ / LV95",GEOGCS["CH1903+",DATUM["CH1903+",SPHEROID["Bessel 1841",' +
      "6377397.155,299.1528128],TOWGS84[674.374,15.056,405.346,0,0,0,0]]," +
      'PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,' +
      'AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4150"]],' +
      'PROJECTION["Hotine_Oblique_Mercator_Azimuth_Center"],' +
      'PARAMETER["latitude_of_center",46.9524055555556],' +
      'PARAMETER["longitude_of_center",7.43958333333333],PARAMETER["azimuth",90],' +
      'PARAMETER["rectified_grid_angle",90],PARAMETER["scale_factor",1],' +
      'PARAMETER["false_easting",2600000],PARAMETER["false_northing",1200000],' +
      'UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],' +
      'AUTHORITY["EPSG","2056"]]',
  },
  {
    // https://epsg.io/28992.proj4 and https://epsg.io/28992.wkt
    code: 28992,
    name: "Amersfoort / RD New",
    proj4:
      "+proj=sterea +lat_0=52.1561605555556 +lon_0=5.38763888888889 +k=0.9999079 +x_0=155000 " +
      "+y_0=463000 +ellps=bessel +towgs84=565.4171,50.3319,465.5524,-0.398957,0.343988,-1.8774,4.0725 " +
      "+units=m +no_defs",
    wkt:
      'PROJCS["RD",GEOGCS["Amersfoort",DATUM["Amersfoort",SPHEROID["Bessel 1841",6377397.155,' +
      "299.1528128],TOWGS84[565.4171,50.3319,465.5524,-0.398957,0.343988,-1.8774,4.0725]]," +
      'PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,' +
      'AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4289"]],PROJECTION["Oblique_Stereographic"],' +
      'PARAMETER["latitude_of_origin",52.1561605555556],' +
      'PARAMETER["central_meridian",5.38763888888889],PARAMETER["scale_factor",0.9999079],' +
      'PARAMETER["false_easting",155000],PARAMETER["false_northing",463000],' +
      'UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],' +
      'AUTHORITY["EPSG","28992"]]',
  },
  {
    // https://epsg.io/25832.proj4 and https://epsg.io/25832.wkt
    code: 25832,
    name: "ETRS89 / UTM zone 32N",
    proj4: "+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
    wkt:
      'PROJCS["ETRS89 / UTM zone 32N",GEOGCS["ETRS89",' +
      'DATUM["European_Terrestrial_Reference_System_1989",SPHEROID["GRS 1980",6378137,' +
      '298.257222101,AUTHORITY["EPSG","7019"]],TOWGS84[0,0,0,0,0,0,0],' +
      'AUTHORITY["EPSG","6258"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],' +
      'UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4258"]],' +
      'PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],' +
      'PARAMETER["central_meridian",9],PARAMETER["scale_factor",0.9996],' +
      'PARAMETER["false_easting",500000],PARAMETER["false_northing",0],' +
      'UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],' +
      'AUTHORITY["EPSG","25832"]]',
  },
  {
    // https://epsg.io/25833.proj4 and https://epsg.io/25833.wkt
    code: 25833,
    name: "ETRS89 / UTM zone 33N",
    proj4: "+proj=utm +zone=33 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
    wkt:
      'PROJCS["ETRS89 / UTM zone 33N",GEOGCS["ETRS89",' +
      'DATUM["European_Terrestrial_Reference_System_1989",SPHEROID["GRS 1980",6378137,' +
      '298.257222101,AUTHORITY["EPSG","7019"]],TOWGS84[0,0,0,0,0,0,0],' +
      'AUTHORITY["EPSG","6258"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],' +
      'UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4258"]],' +
      'PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],' +
      'PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],' +
      'PARAMETER["false_easting",500000],PARAMETER["false_northing",0],' +
      'UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],' +
      'AUTHORITY["EPSG","25833"]]',
  },
  {
    // https://epsg.io/3857.proj4 and https://epsg.io/3857.wkt
    code: 3857,
    name: "WGS 84 / Pseudo-Mercator",
    proj4:
      "+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m " +
      "+nadgrids=@null +wktext +no_defs",
    wkt:
      'PROJCS["WGS 84 / Pseudo-Mercator",GEOGCS["WGS 84",DATUM["WGS_1984",' +
      'SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],' +
      'AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],' +
      'UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]],' +
      'PROJECTION["Mercator_1SP"],PARAMETER["central_meridian",0],' +
      'PARAMETER["scale_factor",1],PARAMETER["false_easting",0],PARAMETER["false_northing",0],' +
      'UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],' +
      'EXTENSION["PROJ4","+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 ' +
      '+k=1 +units=m +nadgrids=@null +wktext +no_defs"],AUTHORITY["EPSG","3857"]]',
  },
];

const UTM_DEFS: readonly CrsDef[] = Array.from({ length: 60 }, (_, i) => i + 1).flatMap((zone) => [
  utmDef(zone, true),
  utmDef(zone, false),
]);

/**
 * Every CRS bundled with the plugin: named national grids, 3857 and UTM zones 1-60 N/S. All are
 * projected and in metres; geographic CRSs such as EPSG:4326 are deliberately absent (ruling R24).
 */
export const EPSG_CATALOG: readonly CrsDef[] = [...NAMED_DEFS, ...UTM_DEFS];
