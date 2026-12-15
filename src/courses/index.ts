import type { CourseDef } from '../world/course';
import { skills } from './skills';
import { pinewood } from './pinewood';
import { dirtyard } from './dirtyard';

/** Course list in career order. */
export const COURSES: CourseDef[] = [skills, pinewood, dirtyard];
