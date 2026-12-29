import { configure } from "@testing-library/dom";

/*
  How long `findBy…` and `waitFor` go on looking. They end as soon as they have found what they wait
  for, so this only decides when a test gives up, and a busy PC can need more than the usual second
  to draw a page.
*/
configure({ asyncUtilTimeout: 15_000 });
