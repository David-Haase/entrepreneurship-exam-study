// course.json without `$schema`, served by scripts/vite/course-content.ts. Only the entry module imports it (D7).
declare module "virtual:course" {
  const course: import("../shared/course.ts").CourseMeta;
  export default course;
}
