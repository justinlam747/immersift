import type { ReferenceScenePlan } from '../../src/core/referenceScene';

export const referenceCity: ReferenceScenePlan = { layout: 'surround', objects: [
  { name: 'City ground', template: 'ground', dimensions: [14, .05, 12], position: [0, 0, 0], rotation: [0, 0, 0], windowRows: 0, windowColumns: 0 },
  { name: 'Main street', template: 'road', dimensions: [2.5, .05, 12], position: [0, .05, 0], rotation: [0, 0, 0], windowRows: 0, windowColumns: 0 },
  { name: 'Clock tower', template: 'tower', dimensions: [2, 6, 2], position: [-4, .05, -3], rotation: [0, 15, 0], windowRows: 3, windowColumns: 2 },
  { name: 'City hall', template: 'building', dimensions: [4, 3, 3], position: [4, .05, -3], rotation: [0, -10, 0], windowRows: 2, windowColumns: 4 },
  { name: 'Street tree', template: 'tree', dimensions: [2, 3, 2], position: [3, .05, 2], rotation: [0, 0, 0], windowRows: 0, windowColumns: 0 },
  { name: 'Park pine', template: 'pine', dimensions: [1.5, 3.5, 1.5], position: [-3, .05, 3], rotation: [0, 0, 0], windowRows: 0, windowColumns: 0 },
  { name: 'Park bench', template: 'bench', dimensions: [1.5, .9, .6], position: [-4, .05, 1], rotation: [0, 0, 0], windowRows: 0, windowColumns: 0 },
] };
