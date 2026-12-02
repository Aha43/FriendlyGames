import '@testing-library/jest-dom/vitest';
import { beforeEach, vi } from 'vitest';
import { forgetStarts } from '../shared/contract';
import { ApiError, gameApi } from '../shared/gameApi';

// Unless a test says otherwise, the backend is one from before challenges (#134): it has no
// contract route, so games start at once. Tests of challenges answer `gameApi.contract` themselves.
beforeEach(() => {
  forgetStarts();
  vi.spyOn(gameApi, 'contract').mockRejectedValue(new ApiError(404, 'not_found', 'No such route.'));
});
