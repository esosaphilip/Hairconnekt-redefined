import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Provider } from '../entities/provider.entity';
import { PortfolioImage } from '../entities/portfolio-image.entity';
import { User } from '../entities/user.entity';
import { Service } from '../entities/service.entity';
import { Favourite } from '../entities/favourite.entity';
import { TimeBlock } from '../entities/time-block.entity';
import { Booking } from '../entities/booking.entity';
import { AvailabilitySchedule } from '../entities/availability-schedule.entity';
import { Review } from '../entities/review.entity';
import { Staff } from '../entities/staff.entity';
import { StaffSchedule } from '../entities/staff-schedule.entity';
import { ProvidersController } from './providers.controller';
import { ProvidersService } from './providers.service';
import { StaffController } from './staff.controller';
import { StaffService } from './staff.service';
import { StaffMailController } from './staff-mail.controller';
import { StaffMailService } from './staff-mail.service';
import { GeocodingModule } from '../common/geocoding/geocoding.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Provider,
      PortfolioImage,
      User,
      Service,
      Favourite,
      TimeBlock,
      Booking,
      AvailabilitySchedule,
      Review,
      Staff,
      StaffSchedule,
    ]),
    GeocodingModule,
  ],
  controllers: [ProvidersController, StaffController, StaffMailController],
  providers: [ProvidersService, StaffService, StaffMailService],
  exports: [ProvidersService, StaffService, StaffMailService],
})
export class ProvidersModule {}
